import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
export const BIN = join(PKG, "bin/sddharness.mjs");
const { NODE_TEST_CONTEXT, ...BASE_ENV } = process.env; // el runner de node:test cambia cómo sale un `node --test` hijo
const ENV = { ...BASE_ENV, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", USER: "dev", HARNESS_AGENT_CMD: "" };

export function sh(cwd, cmd, args, input, extraEnv = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...ENV, ...extraEnv }, input });
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: ENV });
export const node = (cwd, ...args) => sh(cwd, process.execPath, args);
// start exige objetivo y «hecho cuando»: los tests de otras cosas los pasan por defecto.
export const GOAL = ["--objetivo", "el dev quiere una función de suma fiable para la calculadora", "--hecho-cuando", "los tests de aceptación pasan y la demo suma"];
export const spec = (cwd, ...args) => node(cwd, ".harness/spec.mjs", ...args, ...(args[0] === "start" && !args.includes("--objetivo") && !args.includes("--sin-objetivo") ? GOAL : []))
  ;
export const orch = (cwd, ...args) => node(cwd, ".harness/orchestrator.mjs", ...args);

export const write = (cwd, p, body) => { mkdirSync(dirname(join(cwd, p)), { recursive: true }); writeFileSync(join(cwd, p), body); };
export const read = (cwd, p) => readFileSync(join(cwd, p), "utf8");
export const exists = (cwd, p) => existsSync(join(cwd, p));
export const readJson = (cwd, p) => JSON.parse(read(cwd, p));
export const writeJson = (cwd, p, o) => write(cwd, p, JSON.stringify(o, null, 2) + "\n");

// Repo node mínimo con tests `node --test` y el harness instalado.
export function makeRepo({ install = true, factory = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sddh-"));
  git(dir, "init", "-q", "-b", "main");
  writeJson(dir, "package.json", { name: "demo", type: "module", scripts: { test: "node --test" } });
  write(dir, "test/smoke.test.mjs", 'import test from "node:test";\ntest("smoke", () => {});\n');
  if (install) {
    const r = node(dir, BIN, "init"); if (r.status !== 0) throw new Error(r.out);
    // init activa prueba y enjambre (repo nuevo); el resto de tests los desactiva salvo que pidan la fábrica.
    if (!factory) { const s = readJson(dir, "spec.json"); s.rules.require_proof = false; s.rules.break_review = false; writeJson(dir, "spec.json", s); }
  }
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  return dir;
}

export function addFeatures(dir, features) {
  const s = readJson(dir, "spec.json");
  s.features.push(...features);
  writeJson(dir, "spec.json", s);
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "features");
}

export const FEATURE = {
  id: "1", name: "sum", title: "Sumar", description: "Función sum", sdd: true, status: "pending", priority: "P1",
  scope: ["src/sum.mjs"], acceptance: ["sum(a, b) devuelve a + b", "sum lanza TypeError si algún argumento no es número"],
};

// Rellena todas las dimensiones de la entrevista de `f`.
export function fillInterview(dir, f) {
  const p = `.harness/interviews/${f.id}-${f.name}.md`;
  let i = 0;
  write(dir, p, read(dir, p).replace(/\*\*R:\*\* *\n/g, () => `**R:** respuesta ${++i}\n`));
}

// Crítica: prepara la plantilla (spec.mjs critique) y escribe los puntos como lo haría el crítico.
export const CRITIQUE_OK = ["⚠️ [R2] suposición: NaN cuenta como número", "✅ [R1] resuelta: enteros y decimales"];
export function fillCritique(dir, f, items = CRITIQUE_OK) {
  const r = spec(dir, "critique", f.id);
  if (r.status !== 0) throw new Error(r.out);
  const p = `.harness/interviews/${f.id}-${f.name}.critique.md`;
  write(dir, p, read(dir, p).replace(/^- ❓ pendiente: crítica sin hacer$/m, items.map((x) => `- ${x}`).join("\n")));
}

// De pending a aprobada.
export function approveFeature(dir, f) {
  const r0 = spec(dir, "interview", f.id); if (r0.status !== 0) throw new Error(r0.out);
  fillInterview(dir, f);
  fillCritique(dir, f);
  for (const args of [["answer", f.id], ["approve", f.id]]) { const r = spec(dir, ...args); if (r.status !== 0) throw new Error(r.out); }
}

export const SUM_TESTS = `import test from "node:test";
import assert from "node:assert/strict";
import { sum } from "../src/sum.mjs";
test("[1/R1] suma dos números", () => { assert.equal(sum(2, 3), 5); });
test("[1/R2] rechaza no números", () => { assert.throws(() => sum("2", 3), TypeError); });
`;
export const SUM_IMPL = `export function sum(a, b) {
  if (typeof a !== "number" || typeof b !== "number") throw new TypeError("sum espera números");
  return a + b;
}
`;

// Marca [x] todas las tareas del spec, como haría el implementador.
export function markTasks(dir, f) {
  const p = `spec/${f.id}-${f.name}/tasks.md`;
  write(dir, p, read(dir, p).replace(/^(\s*[-*]) \[ \]/gm, "$1 [x]"));
}
