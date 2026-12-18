import test from "node:test";
import assert from "node:assert/strict";
import { makeRepo, addFeatures, approveFeature, fillInterview, spec, orch, git, write, read, readJson, exists, FEATURE, SUM_TESTS, SUM_IMPL, node, BIN } from "./helpers.mjs";

test("init crea harness, memoria, gitignore, hook y HARNESS.md gestionado; doctor en verde", () => {
  const dir = makeRepo();
  for (const p of [".harness/spec.mjs", ".harness/testfirst.mjs", ".harness/hooks/guard.mjs", ".harness/roles/test-author.md", ".harness/VERSION", "docs/CONVENTIONS.md", "spec.json", "CLAUDE.md", "AGENTS.md"]) assert.ok(exists(dir, p), p);
  const gi = read(dir, ".gitignore");
  for (const l of [".harness/logs/", ".harness/frozen/", ".harness/harness-state.json"]) assert.ok(gi.includes(l), l);
  assert.match(read(dir, ".claude/settings.json"), /\.harness\/hooks\/guard\.mjs/);
  assert.match(read(dir, "HARNESS.md"), /sddharness:managed/);
  assert.doesNotMatch(read(dir, "HARNESS.md"), /worktree/i);
  assert.equal(readJson(dir, ".harness/gates.config.json").testFileCmd, "node --test {files}");
  const d = node(dir, BIN, "doctor");
  assert.equal(d.status, 0, d.out);
});

test("init es idempotente", () => {
  const dir = makeRepo();
  const r = node(dir, BIN, "upgrade");
  assert.equal(r.status, 0, r.out);
  assert.equal(git(dir, "status", "--porcelain").trim(), "", "un segundo upgrade no debe cambiar nada");
});

test("answer conserva las respuestas aunque falten dimensiones (antes las borraba)", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1");
  const p = ".harness/interviews/1-sum.md";
  let md = read(dir, p);
  md = md.replace(/(### \[data_model\][^\n]*\n\n\*\*R:\*\*) *\n/, "$1 RESPUESTA_DATA\n").replace(/(### \[tests\][^\n]*\n\n\*\*R:\*\*) *\n/, "$1 RESPUESTA_TESTS\n");
  write(dir, p, md);
  const r = spec(dir, "answer", "1");
  assert.match(r.out, /NO está lista/);
  const after = read(dir, p);
  assert.match(after, /RESPUESTA_DATA/);
  assert.match(after, /RESPUESTA_TESTS/);
  spec(dir, "answer", "1"); // dos veces seguidas tampoco pierde nada
  assert.match(read(dir, p), /RESPUESTA_DATA/);
});

test("answer exige la revisión adversarial cerrada", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1");
  fillInterview(dir, FEATURE, { adversarial: "- ❓ ¿qué pasa con NaN?" });
  let r = spec(dir, "answer", "1");
  assert.match(r.out, /revisión adversarial/);
  assert.equal(readJson(dir, "spec.json").features[0].status, "pending");
  write(dir, ".harness/interviews/1-sum.md", read(dir, ".harness/interviews/1-sum.md").replace("- ❓ ¿qué pasa con NaN?", "- ⚠️ suposición: NaN cuenta como número"));
  r = spec(dir, "answer", "1");
  assert.match(r.out, /spec_ready/);
  spec(dir, "approve", "1");
  assert.match(read(dir, "spec/1-sum/design.md"), /NaN cuenta como número/);
  assert.match(read(dir, "docs/DECISIONS.md"), /Suposiciones aceptadas/);
});

test("las dependencias se respetan en start y en la cola", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE, { ...FEATURE, id: "2", name: "sum2", dependencies: ["1"] }]);
  approveFeature(dir, { ...FEATURE, id: "2", name: "sum2" });
  const r = spec(dir, "start", "2");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /depende de 1/);
  assert.match(orch(dir, "--dry-run").out, /Esperando dependencias: 2/);
});

test("flujo test-first completo: rojo, congelado, verify, revisión del diff y done", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  assert.equal(readJson(dir, "spec.json").features[0].test_first, true);
  assert.match(read(dir, "spec/1-sum/tasks.md"), /\[1\/R1\]/);

  assert.equal(spec(dir, "start", "1").status, 0);
  assert.equal(readJson(dir, "spec.json").features[0].status, "testing");

  let r = spec(dir, "tests-ready", "1");
  assert.match(r.out, /No hay tests nuevos/);

  write(dir, "test/sum.test.mjs", SUM_TESTS.replace(/test\("\[1\/R2\][^\n]*\n/, ""));
  r = spec(dir, "tests-ready", "1");
  assert.match(r.out, /Criterios sin test etiquetado: R2/);

  write(dir, "test/sum.test.mjs", SUM_TESTS);
  write(dir, "src/sum.mjs", SUM_IMPL);
  r = spec(dir, "tests-ready", "1");
  assert.match(r.out, /solo se escriben tests/);

  git(dir, "rm", "-q", "--cached", "--ignore-unmatch", "src/sum.mjs");
  write(dir, "src/sum.mjs", ""); // archivo vacío: el import falla → rojo
  r = spec(dir, "tests-ready", "1");
  assert.match(r.out, /solo se escriben tests/, "src/sum.mjs sigue siendo código de producción");
  node(dir, "-e", "require('fs').rmSync('src',{recursive:true})");

  r = spec(dir, "tests-ready", "1");
  assert.equal(r.status, 0, r.out);
  const f = readJson(dir, "spec.json").features[0];
  assert.equal(f.status, "in_progress");
  assert.deepEqual(Object.keys(f.frozen_tests), ["test/sum.test.mjs"]);
  assert.ok(exists(dir, ".harness/frozen/1.json"), "copia congelada en JSON, invisible para el runner de tests");

  // El implementador "ajusta" el test: lo pilla el gate frozen-tests.
  write(dir, "src/sum.mjs", SUM_IMPL);
  write(dir, "test/sum.test.mjs", SUM_TESTS.replace("5)", "5); assert.ok(true)"));
  r = orch(dir, "--verify", "1");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /frozen-tests/);
  assert.equal(spec(dir, "restore-tests", "1").status, 0);

  r = orch(dir, "--verify", "1");
  assert.equal(r.status, 0, r.out);
  assert.equal(readJson(dir, "spec.json").features[0].status, "review_pending");
  assert.match(git(dir, "log", "--format=%s"), /feat\(sum\)/);
  assert.match(git(dir, "show", "--stat", "--format=", "HEAD~1"), /test\/sum\.test\.mjs/);

  r = spec(dir, "done", "1");
  assert.match(r.out, /Falta la revisión del diff/);
  write(dir, "progress/diffreview_sum.md", "# Revisión\n\nVeredicto: CAMBIOS\n");
  assert.match(spec(dir, "done", "1").out, /pide cambios/);
  write(dir, "progress/diffreview_sum.md", "# Revisión\n\nVeredicto: APROBADO\n");
  r = spec(dir, "done", "1");
  assert.equal(r.status, 0, r.out);
  assert.equal(readJson(dir, "spec.json").features[0].status, "done");
  assert.equal(git(dir, "status", "--porcelain").trim(), "", "todo commiteado; logs y frozen ignorados");
});

test("tests-ready rechaza tests que ya pasan sin implementación", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  write(dir, "test/sum.test.mjs", 'import test from "node:test";\ntest("[1/R1] x", () => {});\ntest("[1/R2] y", () => {});\n');
  const r = spec(dir, "tests-ready", "1");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /PASAN sin implementación/);
});

test("una feature a la vez", () => {
  const dir = makeRepo();
  const f2 = { ...FEATURE, id: "2", name: "other" };
  addFeatures(dir, [FEATURE, f2]);
  approveFeature(dir, FEATURE);
  approveFeature(dir, f2);
  assert.equal(spec(dir, "start", "1").status, 0);
  const r = spec(dir, "start", "2");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /Una feature a la vez/);
});

test("reabrir la entrevista de una feature aprobada retira la aprobación", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  const r = spec(dir, "answer", "1");
  assert.match(r.out, /se retira la aprobación/);
  assert.equal(readJson(dir, "spec.json").features[0].spec_approved, false);
});
