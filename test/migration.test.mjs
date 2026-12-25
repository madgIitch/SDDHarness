import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, sh, git, node, write, read, readJson, writeJson, exists, orch, BIN, PKG, SUM_IMPL } from "./helpers.mjs";
import { migrateGates } from "../lib/install.mjs";

test("migrateGates arregla '--format unix' de ESLint 9 y añade testFileCmd sin tocar lo demás", () => {
  const cfg = { gates: [
    { name: "lint", cmd: "npx eslint . --format unix", maxWarnings: 0, warningPattern: "warning", blocking: true },
    { name: "test", cmd: "corepack pnpm test", blocking: true },
  ] };
  const changes = migrateGates(cfg, { testFileCmd: "corepack pnpm exec vitest run {files}" });
  assert.equal(changes.length, 2);
  assert.equal(cfg.gates[0].cmd, "npx eslint . --max-warnings 0");
  assert.equal(cfg.gates[0].warningPattern, undefined);
  assert.equal(cfg.gates[1].cmd, "corepack pnpm test");
  assert.equal(cfg.testFileCmd, "corepack pnpm exec vitest run {files}");
});

test("upgrade desde la versión bash: sin perder memoria ni features, y el flujo antiguo sigue funcionando", () => {
  const dir = makeRepo({ install: false });
  // Instalación antigua tal cual la dejaba init.sh (bash), como en los repos actuales.
  copyFileSync(join(PKG, "test/fixtures/legacy-init.sh"), join(dir, "init.sh"));
  const r0 = sh(dir, "bash", ["init.sh"]);
  assert.equal(r0.status, 0, r0.out);
  copyFileSync(join(PKG, "test/fixtures/legacy-HARNESS.md"), join(dir, "HARNESS.md"));
  writeJson(dir, ".harness/gates.config.json", { gates: [
    { name: "lint", cmd: "npx eslint . --format unix", maxWarnings: 0, warningPattern: "warning", blocking: true },
    { name: "test", cmd: "node --test", blocking: true }, { name: "diff-scope", blocking: true }] });
  const s = readJson(dir, "spec.json");
  s.features.push({ id: "7", name: "legacy", title: "Legacy", sdd: true, status: "spec_ready", spec_approved: true, scope: ["src/sum.mjs"], acceptance: ["algo"] });
  writeJson(dir, "spec.json", s);
  write(dir, "docs/DECISIONS.md", read(dir, "docs/DECISIONS.md") + "\n## Decisión propia que no se puede perder\n");
  write(dir, ".harness/logs/7-test.log", "log viejo");
  git(dir, "add", "-A", "-f"); git(dir, "commit", "-qm", "legacy");
  assert.ok(git(dir, "ls-files", ".harness/logs").trim(), "el bug antiguo: logs versionados");

  const r = node(dir, BIN, "upgrade");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Migrado desde la versión bash/);
  assert.ok(exists(dir, ".harness/VERSION"));
  assert.ok(exists(dir, ".harness/testfirst.mjs"));
  assert.match(read(dir, "HARNESS.md"), /sddharness:managed/);
  assert.ok(exists(dir, "docs/HARNESS.legacy.md"));
  assert.match(read(dir, "docs/CONVENTIONS.md"), /git push origin main/, "las reglas de ramas del HARNESS antiguo pasan a CONVENTIONS");
  assert.match(read(dir, "docs/DECISIONS.md"), /Decisión propia que no se puede perder/);
  assert.match(read(dir, "init.sh"), /npx -y/, "init.sh del repo pasa a ser un shim");
  assert.doesNotMatch(read(dir, "CLAUDE.md"), /bash init\.sh/);
  assert.equal(git(dir, "ls-files", ".harness/logs").trim(), "", "logs fuera del índice");
  assert.ok(exists(dir, ".harness/logs/7-test.log"), "pero el archivo se queda");
  const gates = readJson(dir, ".harness/gates.config.json");
  assert.equal(gates.gates[0].cmd, "npx eslint . --max-warnings 0");
  assert.equal(gates.testFileCmd, "node --test {files}");
  const spec = readJson(dir, "spec.json");
  assert.equal(spec.rules.test_first, true);
  assert.ok(spec.rules.valid_status.includes("testing"));
  assert.equal(spec.features[0].status, "spec_ready");
  assert.match(read(dir, ".claude/settings.json"), /guard\.mjs/);

  // La feature aprobada con el flujo antiguo se cierra como antes: implementar y --verify, sin fase de tests.
  writeJson(dir, ".harness/gates.config.json", { gates: [{ name: "test", cmd: "node --test", blocking: true }, { name: "diff-scope", blocking: true }] });
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "upgrade");
  write(dir, "src/sum.mjs", SUM_IMPL);
  const v = orch(dir, "--verify", "7");
  assert.equal(v.status, 0, v.out);
  assert.equal(readJson(dir, "spec.json").features[0].status, "review_pending");
});

test("detectGates usa los scripts y el gestor de paquetes del repo (pnpm + vitest)", async () => {
  const { detectGates } = await import("../lib/detect.mjs");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "sddh-detect-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { typecheck: "tsc --noEmit", lint: "eslint .", test: "vitest run" }, devDependencies: { vitest: "^3" } }));
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
  const { config } = detectGates(dir);
  assert.deepEqual(config.gates.map((g) => g.cmd ?? g.name), ["corepack pnpm run typecheck", "corepack pnpm run lint", "corepack pnpm test", "diff-scope", "tasks-complete"]);
  assert.equal(config.testFileCmd, "corepack pnpm exec vitest run {files}");
});

test("upgrade guarda aparte los cambios hechos a mano en los scripts del harness antes de sustituirlos", () => {
  const dir = makeRepo();
  write(dir, ".harness/gates.mjs", read(dir, ".harness/gates.mjs") + "\nexport function tasksCompleteGateLocal() {}\n");
  const r = node(dir, BIN, "upgrade");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /cambios locales en el harness guardados[\s\S]*gates\.mjs/);
  assert.match(read(dir, ".harness/local-changes/gates.mjs"), /tasksCompleteGateLocal/);
  assert.doesNotMatch(read(dir, ".harness/gates.mjs"), /tasksCompleteGateLocal/);
  assert.ok(exists(dir, ".harness/MANIFEST.json"));
  const again = node(dir, BIN, "upgrade");
  assert.doesNotMatch(again.out, /cambios locales/, "sin cambios nuevos, no vuelve a avisar");
});

test("upgrade --commit commitea solo los ficheros que ha cambiado, no el trabajo en curso de docs/ ni .harness/", () => {
  const dir = makeRepo();
  write(dir, ".harness/VERSION", "0.0.0\n"); write(dir, "HARNESS.md", read(dir, "HARNESS.md") + "\nviejo\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "harness viejo");
  // Trabajo en curso de otra feature en sitios que el upgrade comparte.
  write(dir, "docs/DECISIONS.md", read(dir, "docs/DECISIONS.md") + "\n## WIP del 367\n");
  write(dir, ".harness/interviews/367-x.md", "entrevista en curso\n");
  write(dir, "src/wip.mjs", "// a medias\n");
  const r = node(dir, BIN, "upgrade", "--commit");
  assert.equal(r.status, 0, r.out);
  const files = git(dir, "show", "--name-only", "--format=", "HEAD").trim().split("\n");
  assert.ok(files.includes(".harness/VERSION") && files.includes("HARNESS.md"), files.join(","));
  assert.ok(!files.some((f) => f.startsWith("docs/") || f.includes("interviews") || f.startsWith("src/")), files.join(","));
  assert.match(git(dir, "status", "--porcelain", "-uall"), /docs\/DECISIONS\.md[\s\S]*src\/wip\.mjs/);
});

test("upgrade sin --commit imprime el comando exacto con solo sus ficheros", () => {
  const dir = makeRepo();
  write(dir, ".harness/VERSION", "0.0.0\n"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "v vieja");
  write(dir, "docs/DECISIONS.md", read(dir, "docs/DECISIONS.md") + "\nWIP\n");
  const r = node(dir, BIN, "upgrade");
  assert.match(r.out, /git add -- \.harness\/VERSION/);
  assert.doesNotMatch(r.out, /git add -- [^\n]*docs\//);
});

test("init en una carpeta que aún no es repo git lo crea; upgrade no", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const a = mkdtempSync(join(tmpdir(), "sddh-norepo-"));
  let r = node(a, BIN, "upgrade");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /no es un repo git/);
  r = node(a, BIN, "init", "#", "repo", "nuevo");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /repo git creado/);
  assert.match(r.out, /¿has pegado un comentario/);
  assert.ok(exists(a, ".harness/VERSION"));
});
