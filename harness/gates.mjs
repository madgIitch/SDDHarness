// Gates deterministas: comandos del repo + diff-scope + tests congelados.
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { ALWAYS, MANAGED, changedFiles, matchesAny, readGatesConfig, loadSpec, claimedByOthers } from "./common.mjs";
import { frozenViolations, acceptanceGate } from "./testfirst.mjs";

// 64 MB: la salida completa de la suite no debe cortarse (el límite por defecto de execSync es 1 MB).
const MAX_BUFFER = 64 * 1024 * 1024;
// Sin NODE_TEST_CONTEXT: si el harness corre dentro de otro `node --test`, los `node --test` hijos no informan bien su salida.
const { NODE_TEST_CONTEXT, ...ENV } = process.env;
export function run(cmd) {
  try { return { ok: true, out: execSync(cmd, { stdio: "pipe", encoding: "utf8", maxBuffer: MAX_BUFFER, env: ENV }) }; }
  catch (e) { return { ok: false, out: (e.stdout ?? "") + (e.stderr ?? "") + (e.code === "ENOBUFS" ? "\n[gates] salida demasiado grande: el proceso se cortó" : "") }; }
}

/**
 * Resumen de la salida de un gate fallido: líneas que señalan un fallo + final de la salida
 * (los runners dejan los fallos al final o repartidos entre cientos de líneas en verde).
 * La salida completa queda en `.harness/logs/` (ver `saveLog`).
 */
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const SIGNAL = [
  /(^|\s)(FAIL|FAILED)\b/, // vitest y pytest
  /(^|\s)[×✗✖]\s/, // test fallido en vitest
  /AssertionError|TypeError|ReferenceError|SyntaxError/,
  /^\s*(Error|ERROR)\b/,
  /error TS\d+/, // tsc
  /\s\d+:\d+\s+error\s/, // eslint
  /^\s*(Expected|Received)\b|expected .* to /, // aserciones
  /Test Files\s|^\s*Tests\s+\d/, // resumen de vitest
  /^\s*❯ .*\.(test|spec)\.[cm]?[tj]sx?:\d+/, // posición del fallo en vitest
  /^E\s{2,}|short test summary/, // pytest
  /^not ok \d+/, // node --test (TAP)
  /Archivos fuera de scope|Tests congelados|warnings \(máx|\[gates\]/, // gates propios
];
export function failureDigest(raw, { maxLines = 60, tailChars = 2500 } = {}) {
  const out = String(raw ?? "").replace(ANSI, "").replace(/\r/g, "");
  const seen = new Set(), signals = [];
  for (const line of out.split("\n")) {
    const text = line.trimEnd();
    // Las líneas JSON son logs de la app durante los tests, no fallos.
    if (!text.trim() || text.trimStart().startsWith("{") || seen.has(text) || !SIGNAL.some((p) => p.test(text))) continue;
    seen.add(text);
    signals.push(text.length > 300 ? `${text.slice(0, 300)}…` : text);
    if (signals.length >= maxLines) { signals.push("… (más líneas de fallo en el log completo)"); break; }
  }
  const tail = out.length > tailChars ? `…${out.slice(-tailChars)}` : out;
  return [signals.length ? `Líneas de fallo:\n${signals.join("\n")}` : "Sin líneas de fallo reconocibles.", `Final de la salida:\n${tail.trim()}`].join("\n\n");
}

/** Guarda la salida completa del gate fallido (se sobrescribe en cada intento; no se versiona). */
export function saveLog(task, gateName, out, dir = new URL("./logs/", import.meta.url)) {
  try {
    mkdirSync(dir, { recursive: true });
    const name = `${String(task?.id ?? "sin-id").replace(/[^\w.-]+/g, "_")}-${String(gateName).replace(/[^\w.-]+/g, "_")}.log`;
    writeFileSync(new URL(name, dir), String(out ?? "").replace(ANSI, ""));
    return `.harness/logs/${name}`;
  } catch { return null; }
}

// Solo se pueden tocar el scope aprobado, la memoria/estado del harness y los tests congelados de la feature.
// Lo que es de otra feature abierta en paralelo no cuenta (ni se commitea con esta).
export function diffScopeGate(task, spec = safeSpec()) {
  const declared = task.scope ?? [];
  if (declared.length === 0) return { ok: true, out: "" };
  const allowed = [...declared, ...ALWAYS, ...MANAGED, ...Object.keys(task.frozen_tests ?? {})];
  const outside = changedFiles().filter((f) => !matchesAny(f, allowed) && !(spec && claimedByOthers(spec, task, f)));
  return outside.length === 0 ? { ok: true, out: "" } : { ok: false, out: `Archivos fuera de scope: ${outside.join(", ")}` };
}

// Todas las casillas de spec/<id>-<name>/tasks.md marcadas (incluidas las de la fase de tests).
export function tasksCompleteGate(task) {
  const path = `spec/${task.id}-${task.name}/tasks.md`;
  if (task.sdd === false || !existsSync(path)) return { ok: true, out: "" };
  const open = readFileSync(path, "utf8").split("\n").filter((l) => /^\s*[-*] \[ \]/.test(l)).map((l) => l.trim());
  return open.length === 0 ? { ok: true, out: "" }
    : { ok: false, out: `[gates] Tareas sin marcar en ${path} (marca [x] las hechas; si una ya no aplica, dilo al dev):\n${open.join("\n")}` };
}

function safeSpec() { try { return loadSpec(); } catch { return null; } }

export function frozenGate(task) {
  const bad = frozenViolations(task);
  return bad.length === 0 ? { ok: true, out: "" }
    : { ok: false, out: `Tests congelados modificados o borrados: ${bad.join(", ")}\nLos tests de aceptación no se tocan al implementar. Restaura con: node .harness/spec.mjs restore-tests ${task.id}` };
}

// Gates integrados: se usan poniendo solo su nombre en gates.config.json (sin cmd). Un gate propio del repo
// va como "cmd" (p. ej. "node scripts/mi-gate.mjs"), nunca editando este fichero: upgrade lo regenera.
export const BUILTIN = {
  "diff-scope": (task) => diffScopeGate(task),
  "frozen-tests": (task) => frozenGate(task),
  "acceptance": (task, cfg) => acceptanceGate(task, cfg),
  "tasks-complete": (task) => tasksCompleteGate(task),
};

export async function runGates(task, cfg = readGatesConfig()) {
  const failures = [];
  const gates = [...cfg.gates];
  if (task.frozen_tests && !gates.some((g) => g.name === "acceptance")) {
    const testAt = gates.findIndex((g) => g.name === "test");
    gates.splice(testAt === -1 ? gates.length : testAt + 1, 0, { name: "acceptance", blocking: true });
  }
  if (task.frozen_tests && !gates.some((g) => g.name === "frozen-tests")) gates.unshift({ name: "frozen-tests", blocking: true });
  for (const gate of gates) {
    const builtin = BUILTIN[gate.name];
    let res = gate.cmd ? run(gate.cmd) : builtin ? builtin(task, cfg)
      : { ok: false, out: `[gates] El gate "${gate.name}" no tiene "cmd" y no es un gate integrado (${Object.keys(BUILTIN).join(", ")}). Ponle un comando o quítalo de .harness/gates.config.json (lo hace el dev).` };
    if (res.ok && gate.maxWarnings != null && gate.warningPattern) {
      const n = (res.out.match(new RegExp(gate.warningPattern, "gm")) ?? []).length;
      if (n > gate.maxWarnings) res = { ok: false, out: `${n} warnings (máx ${gate.maxWarnings})\n${res.out}` };
    }
    if (!res.ok) {
      const log = saveLog(task, gate.name, res.out);
      failures.push(`### Gate fallido: ${gate.name}\n${failureDigest(res.out)}${log ? `\n\nSalida completa: ${log}` : ""}`);
      if (gate.blocking !== false) break;
    }
  }
  return { passed: failures.length === 0, failureOutput: failures.join("\n\n") };
}
