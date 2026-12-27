import test from "node:test";
import assert from "node:assert/strict";
import { makeRepo, addFeatures, approveFeature, markTasks, spec, orch, node, git, write, read, readJson, exists, BIN, FEATURE, SUM_TESTS, SUM_IMPL } from "./helpers.mjs";

test("start exige repetir el objetivo y un «hecho cuando» medible, y lo deja en goal.md", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  let r = spec(dir, "start", "1", "--sin-objetivo");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /repite el objetivo con tus palabras[\s\S]*--hecho-cuando/);
  r = spec(dir, "start", "1", "--objetivo", "sumar", "--hecho-cuando", "ya");
  assert.notEqual(r.status, 0, "demasiado corto");
  r = spec(dir, "start", "1", "--objetivo", "una suma que no acepte texto, para la calculadora", "--hecho-cuando", "sum(2,3)=5 y sum('2',3) lanza TypeError, en tests");
  assert.equal(r.status, 0, r.out);
  assert.match(read(dir, "spec/1-sum/goal.md"), /## Hecho cuando\n\nsum\(2,3\)=5/);
  assert.match(readJson(dir, "spec.json").features[0].done_when, /TypeError/);
});

test("lecciones: cada corrección queda abierta hasta que un check la hace imposible", () => {
  const dir = makeRepo();
  let r = spec(dir, "leccion", "los agentes añaden flags de config sin registrarlos en el schema");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /L1 abierta[\s\S]*cambia el código o el diseño/);
  assert.match(read(dir, "docs/LESSONS.md"), /## L1 · \d{4}-\d\d-\d\d · abierta\n\nCorrección: los agentes añaden flags/);
  assert.match(node(dir, BIN, "doctor").out, /Lecciones abiertas[^\n]*L1/);
  assert.match(spec(dir, "leccion", "L1", "--check", "ok").out, /qué lo impide ahora/);
  r = spec(dir, "leccion", "L1", "--check", "lint: regla no-unregistered-flag en eslint.config.js; el build falla");
  assert.equal(r.status, 0, r.out);
  assert.match(read(dir, "docs/LESSONS.md"), /## L1 · [^\n]+ · cerrada\n\nCorrección: [^\n]+\nCheck: lint: regla no-unregistered-flag/);
  assert.doesNotMatch(node(dir, BIN, "doctor").out, /Lecciones abiertas/);
  assert.equal(git(dir, "status", "--porcelain").trim(), "");
});

test("fábrica completa en un repo nuevo: done exige el enjambre que intenta romperlo y la prueba usando la app", () => {
  const dir = makeRepo({ factory: true });
  const rules = readJson(dir, "spec.json").rules;
  assert.equal(rules.require_proof, true); assert.equal(rules.break_review, true);
  for (const p of ["docs/FEATURE_MAP.md", "docs/LESSONS.md", ".claude/agents/sdd-verifier.md", ".claude/agents/sdd-breaker.md", ".claude/agents/sdd-weeder.md"]) assert.ok(exists(dir, p), p);
  assert.match(read(dir, ".gitignore"), /\.harness\/proof\//);
  assert.match(read(dir, "docs/CONVENTIONS.md"), /## Verificación/);

  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  write(dir, "test/sum.test.mjs", SUM_TESTS);
  assert.equal(spec(dir, "tests-ready", "1").status, 0);
  write(dir, "src/sum.mjs", SUM_IMPL); markTasks(dir, FEATURE);
  const v = orch(dir, "--verify", "1");
  assert.equal(v.status, 0, v.out);
  assert.match(read(dir, "progress/review_sum.md"), /sdd-verifier[\s\S]*sdd-breaker/);
  write(dir, "progress/diffreview_sum.md", "Veredicto: APROBADO\n");

  let r = spec(dir, "done", "1");
  assert.match(r.out, /Falta el intento de romperlo/);
  write(dir, "progress/breakreview_sum.md", "Veredicto: CAMBIOS\n## condiciones malas\n- [rompe] sum(NaN, 1)\n");
  assert.match(spec(dir, "done", "1").out, /Han roto la feature/);
  write(dir, "progress/breakreview_sum.md", "Veredicto: APROBADO\n## build\n- [ok] build limpio\n");

  r = spec(dir, "done", "1");
  assert.match(r.out, /Falta progress\/proof_sum\.md/);
  write(dir, "progress/proof_sum.md", "# Prueba\n\n- R1: .harness/proof/sum/r1.png — 2+3=5 en la demo\n- R2: .harness/proof/sum/r2.log\n");
  assert.match(spec(dir, "done", "1").out, /R1: ningún artefacto/);
  write(dir, ".harness/proof/sum/r1.png", "png");
  write(dir, "progress/proof_sum.md", "# Prueba\n\n- R1: .harness/proof/sum/r1.png — 2+3=5 en la demo\n- R2: cubierto por el test congelado [1/R2] (no es visible en la UI)\n");
  r = spec(dir, "done", "1");
  assert.equal(r.status, 0, r.out);
  assert.equal(readJson(dir, "spec.json").features[0].status, "done");
});

test("rule: el dev cambia una regla conocida; una desconocida se rechaza", () => {
  const dir = makeRepo();
  assert.equal(spec(dir, "rule", "require_proof", "true").status, 0);
  assert.equal(readJson(dir, "spec.json").rules.require_proof, true);
  assert.match(spec(dir, "rule", "inventada", "1").out, /Regla desconocida/);
});
