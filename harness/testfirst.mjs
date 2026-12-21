// Fase test-first: tests de aceptación escritos ANTES de implementar, en rojo y congelados.
// El agente que implementa no puede ajustar los tests a su código (reward hacking): si los toca, falla el gate.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { ALWAYS, MANAGED, changedFiles, changedSince, featureBase, escapeRe, fileHash, matchesAny, readGatesConfig, activeFeatures, claimedByOthers } from "./common.mjs";
import { run, saveLog, failureDigest } from "./gates.mjs";

const FROZEN_DIR = ".harness/frozen";

// Etiqueta que une un test con un criterio: "[<id>/R<n>]" en el nombre del test o "@req <id>/R<n>" en un comentario.
export const reqTag = (id, n) => `[${id}/R${n}]`;
export function tagRegex(id) { return new RegExp(`(?:\\[|@req\\s+)${escapeRe(id)}/R(\\d+)\\b`, "g"); }

// Tests nuevos o cambiados desde que empezó la feature, estén commiteados o no (un commit intermedio,
// como el de un upgrade, no los esconde).
// Con varias features en paralelo, un test es de esta si lleva su etiqueta [<id>/Rn] (los de las demás llevan la suya).
export function featureTestFiles(spec, f) {
  const files = changedSince(featureBase(f)).filter((p) => matchesAny(p, spec.rules.test_patterns) && existsSync(p) && !claimedByOthers(spec, f, p));
  if (!activeFeatures(spec, f).length) return files;
  return files.filter((p) => tagRegex(f.id).test(readFileSync(p, "utf8")));
}

// Criterios de aceptación (R1..Rn) sin ningún test etiquetado.
export function untracedRequirements(f, files) {
  const covered = new Set();
  for (const file of files) for (const m of readFileSync(file, "utf8").matchAll(tagRegex(f.id))) covered.add(Number(m[1]));
  return (f.acceptance ?? []).map((_, i) => i + 1).filter((n) => !covered.has(n));
}

/**
 * Agrupa ficheros de test por el comando que los ejecuta. Repos con varios lenguajes: `testFileCmds`
 * ({ "<glob>": "<cmd con {files}>" }, se usa el primero que encaje); `testFileCmd` vale para el resto.
 * Devuelve { groups: [{ cmd, files }], missing: [ficheros sin comando] }.
 */
export function commandGroups(files, cfg = readGatesConfig()) {
  const map = new Map(), missing = [];
  for (const f of files) {
    const glob = Object.keys(cfg.testFileCmds ?? {}).find((g) => matchesAny(f, [g]));
    const cmd = glob ? cfg.testFileCmds[glob] : cfg.testFileCmd;
    if (!cmd) { missing.push(f); continue; }
    if (!map.has(cmd)) map.set(cmd, []);
    map.get(cmd).push(f);
  }
  return { groups: [...map].map(([cmd, fs]) => ({ cmd, files: fs })), missing };
}
const fill = (cmd, files) => cmd.replace("{files}", files.map((f) => `"${f}"`).join(" "));
const noCmdHelp = (missing) => `Sin comando de tests para: ${missing.join(", ")}. El dev lo configura con: node .harness/spec.mjs test-cmd "<glob>" "<comando con {files}>"`;

// Rojo: los tests nuevos tienen que fallar antes de implementar (si ya pasan, no prueban nada).
export function redCheck(files, cfg = readGatesConfig()) {
  const { groups, missing } = commandGroups(files, cfg);
  if (!groups.length) {
    // Sin comandos por fichero: suite entera (más débil; en repos con varios lenguajes puede no recoger los tests).
    const suite = cfg.gates.find((g) => g.name === "test")?.cmd;
    if (!suite) return { ok: false, cmd: null, out: noCmdHelp(files) };
    const res = run(suite);
    return { ok: !res.ok, cmd: suite, out: res.out, scoped: false };
  }
  if (missing.length) return { ok: false, cmd: null, out: noCmdHelp(missing) };
  const outs = [];
  for (const g of groups) {
    const cmd = fill(g.cmd, g.files), res = run(cmd);
    outs.push(`$ ${cmd}\n${res.out}`);
    if (res.ok) return { ok: false, cmd, out: outs.join("\n"), scoped: true };
  }
  return { ok: true, cmd: groups.map((g) => fill(g.cmd, g.files)).join(" ; "), out: outs.join("\n"), scoped: true };
}

/**
 * Verde: en --verify los tests congelados se ejecutan SIEMPRE con su comando, aunque la suite del repo
 * no los recoja (p. ej. tests de Python en un repo cuya suite es `pnpm test`).
 */
export function acceptanceGate(task, cfg = readGatesConfig()) {
  const files = Object.keys(task.frozen_tests ?? {});
  if (!files.length) return { ok: true, out: "", skipped: true };
  const { groups, missing } = commandGroups(files, cfg);
  if (!groups.length) return { ok: true, out: "", skipped: true }; // sin comandos: lo cubre la suite (gate test)
  if (missing.length) return { ok: false, out: `[gates] ${noCmdHelp(missing)}` };
  for (const g of groups) {
    const cmd = fill(g.cmd, g.files), res = run(cmd);
    if (!res.ok) return { ok: false, out: `$ ${cmd}\n${res.out}` };
  }
  return { ok: true, out: "" };
}

/**
 * testing → in_progress. Comprueba: solo se tocaron tests (y memoria), hay al menos un test,
 * cada criterio tiene un test etiquetado y los tests fallan. Luego los congela (hash + copia local).
 * Muta `f` y devuelve { ok, problems[] }; quien llama guarda spec.json.
 */
export function testsReady(spec, f, cfg = readGatesConfig()) {
  const problems = [];
  const files = featureTestFiles(spec, f);
  const extra = changedFiles().filter((p) => !matchesAny(p, [...spec.rules.test_patterns, ...ALWAYS, ...MANAGED, ...(f.test_support ?? [])]) && !claimedByOthers(spec, f, p));
  const looksTest = (p) => /(^|\/)(tests?|__tests__)\/|(^|\/)test_[^/]*$|_test\.[^/]+$|\.(test|spec)\.[^/]+$/.test(p);
  const strayTests = extra.filter(looksTest), other = extra.filter((p) => !looksTest(p));
  if (strayTests.length) problems.push(`Parecen tests pero no encajan con rules.test_patterns: ${strayTests.join(", ")}. El dev puede añadir el patrón: node .harness/spec.mjs test-patterns "<patrón>"`);
  if (other.length) problems.push(`En la fase de tests solo se escriben tests. Fuera de los patrones de test: ${other.join(", ")}. Si son fixtures, el dev los permite con: node .harness/spec.mjs test-support ${f.id} <ruta>…`);
  if (!files.length) problems.push(`No hay tests nuevos desde que empezó la feature${featureBase(f) ? ` (${featureBase(f).slice(0, 8)})` : ""} (patrones: ${spec.rules.test_patterns.join(", ")}).`);
  const missing = files.length ? untracedRequirements(f, files) : [];
  if (missing.length) problems.push(`Criterios sin test etiquetado: ${missing.map((n) => `R${n}`).join(", ")}. Pon ${reqTag(f.id, missing[0])} en el nombre del test o "@req ${f.id}/R${missing[0]}" en un comentario.`);
  if (problems.length) return { ok: false, problems };

  const red = redCheck(files, cfg);
  if (!red.ok) {
    const log = saveLog(f, "red", red.out);
    problems.push(red.cmd
      ? `Los tests nuevos PASAN sin implementación (\`${red.cmd}\`): no demuestran nada. Haz que comprueben el comportamiento pedido.${log ? ` Salida: ${log}` : ""}`
      : red.out);
    return { ok: false, problems };
  }
  f.frozen_tests = Object.fromEntries(files.map((p) => [p, fileHash(p)]));
  snapshot(f, files);
  f.tests_ready_at = new Date().toISOString();
  f.status = "in_progress";
  return { ok: true, problems: [], files, red: { cmd: red.cmd, scoped: red.scoped, digest: failureDigest(red.out, { maxLines: 15, tailChars: 600 }) } };
}

// Copia local de los tests congelados en un JSON: si fueran archivos .test.* los recogería el runner de tests.
const snapshotPath = (f) => `${FROZEN_DIR}/${String(f.id).replace(/[^\w.-]+/g, "_")}.json`;
export function snapshot(f, files) {
  mkdirSync(FROZEN_DIR, { recursive: true });
  writeFileSync(snapshotPath(f), JSON.stringify(Object.fromEntries(files.map((p) => [p, readFileSync(p).toString("base64")]))));
}

// Tests congelados que ya no coinciden con su hash (modificados o borrados).
export function frozenViolations(f) {
  return Object.entries(f.frozen_tests ?? {}).filter(([p, h]) => fileHash(p) !== h).map(([p]) => p);
}

// Restaura los tests congelados desde la copia local (útil tras un reset o si el agente los tocó).
export function restoreFrozen(f) {
  const files = Object.keys(f.frozen_tests ?? {});
  if (!files.length) return [];
  const sp = snapshotPath(f);
  if (!existsSync(sp)) throw new Error(`No hay copia congelada en esta máquina (${sp}). Recupera los tests de git o repite la fase de tests.`);
  const snap = JSON.parse(readFileSync(sp, "utf8"));
  for (const p of files) {
    if (!(p in snap)) throw new Error(`La copia congelada no incluye ${p}.`);
    if (dirname(p) !== ".") mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, Buffer.from(snap[p], "base64"));
  }
  return files;
}

export function clearFrozen(f) { rmSync(snapshotPath(f), { force: true }); }

// Contenido congelado de cada test (desde la copia local), o null si no hay copia en esta máquina.
export function frozenContents(f) {
  const sp = snapshotPath(f);
  if (!existsSync(sp)) return null;
  const snap = JSON.parse(readFileSync(sp, "utf8"));
  return Object.fromEntries(Object.entries(snap).map(([p, b64]) => [p, Buffer.from(b64, "base64").toString("utf8")]));
}
