#!/usr/bin/env node
// sddharness — instala, actualiza y diagnostica el SDD Harness en el repo actual.
//   npx -y github:madgIitch/SDDHarness init      # repo nuevo
//   npx -y github:madgIitch/SDDHarness upgrade   # repo con la versión bash o una anterior (igual de seguro)
//   npx -y github:madgIitch/SDDHarness doctor    # diagnóstico, no cambia nada
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { install, VERSION, INSTALL_CMD, BUILTIN_GATES } from "../lib/install.mjs";
import { STATUSES, ACTIVE } from "../harness/common.mjs";
import { sounds } from "../lib/sounds.mjs";
import { commit } from "../harness/common.mjs";

const root = process.cwd();
const [cmd = "help", ...extra] = process.argv.slice(2);
// Argumentos sobrantes suelen ser comentarios pegados de la documentación (zsh no ignora "#" en la terminal).
const KNOWN = new Set(["--commit", "on", "off"]);
const stray = extra.filter((a) => !KNOWN.has(a));
if (stray.length) console.log(`⚠️  Ignoro argumentos que no conozco: ${stray.join(" ")}${stray.some((a) => a.startsWith("#")) ? " (¿has pegado un comentario de la documentación?)" : ""}`);

function runInstall(label) {
  const doCommit = process.argv.includes("--commit");
  console.log(`\n== sddharness ${label} v${VERSION}\n`);
  const { legacy, notes, files } = install(root, { createRepo: label === "init" });
  console.log(`\n✅ Hecho.${legacy ? " Migrado desde la versión bash." : ""}`);
  if (notes.length) { console.log("\nA revisar:"); notes.forEach((n) => console.log(`  - ${n}`)); }
  const message = `chore: sddharness v${VERSION}`;
  if (!files.length) console.log("\nNingún fichero cambió: no hay nada que commitear.");
  else if (doCommit) {
    if (commit(files, message)) console.log(`\nCommit "${message}" con solo los ${files.length} ficheros del harness (tu trabajo en curso no entra).`);
  } else {
    console.log(`\nFicheros que ha cambiado el upgrade (${files.length}). Para commitear SOLO estos:`);
    console.log(`  git add -- ${files.join(" ")} && git commit -m "${message}" -- ${files.join(" ")}`);
    console.log(`  o la próxima vez: ${INSTALL_CMD} upgrade --commit`);
  }
  console.log(`\nDiagnóstico en cualquier momento: ${INSTALL_CMD} doctor`);
}

function doctor() {
  const at = (p) => join(root, p);
  const issues = [], ok = [];
  const v = existsSync(at(".harness/VERSION")) ? readFileSync(at(".harness/VERSION"), "utf8").trim() : null;
  if (!existsSync(at(".harness"))) issues.push(`No hay .harness/: ${INSTALL_CMD} init`);
  else if (!v) issues.push(`.harness/ es la versión bash antigua: ${INSTALL_CMD} upgrade`);
  else if (v !== VERSION) issues.push(`.harness/ está en v${v}; este paquete es v${VERSION}: ${INSTALL_CMD} upgrade`);
  else ok.push(`.harness/ v${v}`);

  if (existsSync(at(".harness/gates.config.json"))) {
    const cfg = JSON.parse(readFileSync(at(".harness/gates.config.json"), "utf8"));
    for (const g of cfg.gates ?? []) {
      if (/--format\s+unix/.test(g.cmd ?? "")) issues.push(`gate ${g.name}: '--format unix' no existe en ESLint 9 (upgrade lo arregla)`);
      if (/TODO/.test(g.cmd ?? "")) issues.push(`gate ${g.name}: comando sin definir`);
      if (!g.cmd && !BUILTIN_GATES.includes(g.name)) issues.push(`gate ${g.name}: sin "cmd" y no es integrado (${BUILTIN_GATES.join(", ")}): fallará siempre en --verify`);
    }
    const perGlob = Object.entries(cfg.testFileCmds ?? {});
    if (!cfg.testFileCmd && !perGlob.length) issues.push('Sin comando de tests por fichero: el rojo de test-first usa la suite entera (spec.mjs test-cmd)');
    if (cfg.testFileCmd) ok.push(`testFileCmd: ${cfg.testFileCmd}`);
    perGlob.forEach(([g, c]) => ok.push(`tests ${g}: ${c}`));
  }
  const gi = existsSync(at(".gitignore")) ? readFileSync(at(".gitignore"), "utf8") : "";
  for (const l of [".harness/logs/", ".harness/frozen/", ".harness/harness-state.json"]) if (!gi.includes(l)) issues.push(`.gitignore sin ${l}`);
  const settings = existsSync(at(".claude/settings.json")) ? readFileSync(at(".claude/settings.json"), "utf8") : "";
  if (!settings.includes(".harness/hooks/guard.mjs")) issues.push("Hook guard de Claude Code no instalado (upgrade lo añade)"); else ok.push("hook guard instalado");
  const agents = ["spec-critic", "test-author", "diff-reviewer", "verifier", "breaker", "weeder"].filter((r) => !existsSync(at(`.claude/agents/sdd-${r}.md`)));
  if (agents.length) issues.push(`Faltan subagentes de Claude Code: ${agents.map((r) => `sdd-${r}`).join(", ")} (upgrade los añade)`); else ok.push("subagentes sdd-* instalados");
  if (existsSync(at("HARNESS.md")) && !readFileSync(at("HARNESS.md"), "utf8").includes("sddharness:managed")) issues.push("HARNESS.md antiguo (no gestionado): upgrade lo guarda en docs/HARNESS.legacy.md");

  if (existsSync(at("spec.json"))) {
    const spec = JSON.parse(readFileSync(at("spec.json"), "utf8"));
    const ids = new Set(spec.features.map((f) => String(f.id)));
    for (const f of spec.features) {
      if (!STATUSES.includes(f.status)) issues.push(`feature ${f.id}: estado desconocido '${f.status}'`);
      for (const d of f.dependencies ?? []) if (!ids.has(String(d))) issues.push(`feature ${f.id}: depende de ${d}, que no existe`);
    }
    const active = spec.features.filter((f) => ACTIVE.includes(f.status));
    const n = spec.rules?.max_active_features, max = spec.rules?.one_feature_at_a_time === false && (n == null || n === 1) ? Infinity : (Number.isInteger(n) && n > 0 ? n : 1);
    if (active.length > max) issues.push(`Hay ${active.length} features abiertas y el límite es ${max}: ${active.map((f) => `${f.id} (${f.status})`).join(", ")} (spec.mjs max-active <n>)`);
    else ok.push(`features abiertas: ${active.length}/${max === Infinity ? "∞" : max}`);
    if (existsSync(at(".harness/interviews"))) {
      for (const name of readdirSync(at(".harness/interviews"))) {
        const f = spec.features.find((x) => name.startsWith(`${x.id}-`));
        if (f && !f.spec_approved && !readFileSync(at(`.harness/interviews/${name}`), "utf8").includes("## Revisión adversarial")) {
          issues.push(`entrevista ${name}: sin sección "## Revisión adversarial" (answer la añade al volver a correrlo)`);
        }
      }
    }
    ok.push(`${spec.features.length} features en spec.json`);
    if (existsSync(at("docs/LESSONS.md"))) {
      const open = [...readFileSync(at("docs/LESSONS.md"), "utf8").matchAll(/^## (L\d+) · [^·\n]+ · abierta/gm)].map((m) => m[1]);
      if (open.length) issues.push(`Lecciones abiertas (errores que aún se pueden repetir): ${open.join(", ")} — conviértelas en un check`);
    }
    if (spec.rules?.require_proof && !existsSync(at("docs/FEATURE_MAP.md"))) issues.push("require_proof activo pero falta docs/FEATURE_MAP.md");
  }
  ok.forEach((m) => console.log(`  ✅ ${m}`));
  issues.forEach((m) => console.log(`  ⚠️  ${m}`));
  if (!issues.length) console.log("\nTodo en orden.");
  process.exitCode = issues.length ? 1 : 0;
}

try {
  if (cmd === "init") runInstall("init");
  else if (cmd === "upgrade" || cmd === "--force") runInstall("upgrade");
  else if (cmd === "doctor") doctor();
  else if (cmd === "sounds") {
    const mode = process.argv[3] === "off" ? "off" : "on";
    const r = sounds(mode);
    console.log(mode === "off" ? `🔇 Sonidos quitados de ${r.settingsPath}.` : `🔔 Sonidos activados en ${r.settingsPath} (tu usuario, todos los proyectos):`);
    if (mode !== "off") { console.log("  - Stop → al terminar una tarea"); console.log("  - Notification → cuando necesita tu permiso o tu respuesta"); }
    if (r.removed.length) { console.log("  Sustituidos (para no sonar dos veces):"); r.removed.forEach((x) => console.log(`    ${x}`)); }
    console.log(`  Copia de seguridad: ${r.settingsPath}.bak. Abre /hooks o reinicia Claude Code para que los cargue.`);
    if (mode !== "off") console.log("  Otro sonido: variables SDDHARNESS_SOUND_DONE / SDDHARNESS_SOUND_ATTENTION con la ruta del archivo.");
  }
  else if (cmd === "version" || cmd === "--version") console.log(VERSION);
  else console.log(`sddharness v${VERSION}\n\nUso: ${INSTALL_CMD} <init|upgrade|doctor|sounds [on|off]|version>\n\n  init     instala en el repo actual\n  upgrade  actualiza (también desde la versión bash); no pisa memoria, spec.json ni gates\n           --commit: commitea solo los ficheros que ha cambiado\n  doctor   diagnóstico sin cambios\n  sounds   sonido al terminar y al pedir permiso (Claude Code, a nivel de usuario; Linux, Windows y macOS)`);
} catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
