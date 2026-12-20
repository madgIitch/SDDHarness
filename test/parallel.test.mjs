import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { makeRepo, addFeatures, approveFeature, markTasks, spec, orch, sh, git, write, read, readJson, FEATURE, SUM_TESTS, SUM_IMPL } from "./helpers.mjs";

const MUL = { ...FEATURE, id: "2", name: "mul", title: "Multiplicar", scope: ["src/mul.mjs"], acceptance: ["mul(a, b) devuelve a * b", "mul lanza TypeError si algún argumento no es número"] };
const MUL_TESTS = SUM_TESTS.replaceAll("sum", "mul").replaceAll("[1/", "[2/").replace("mul(2, 3), 5", "mul(2, 3), 6");
const MUL_IMPL = SUM_IMPL.replaceAll("sum", "mul").replace("a + b", "a * b");
const guard = (dir, file) => sh(dir, process.execPath, [".harness/hooks/guard.mjs"], JSON.stringify({ cwd: dir, tool_input: { file_path: join(dir, file) } }));

test("varias features en paralelo: cada una ve, verifica y commitea solo lo suyo", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE, MUL, { ...FEATURE, id: "3", name: "solapa", scope: ["src/"] }]);
  for (const f of [FEATURE, MUL, { ...FEATURE, id: "3", name: "solapa" }]) approveFeature(dir, f);

  assert.equal(spec(dir, "start", "1").status, 0);
  let r = spec(dir, "start", "2");
  assert.match(r.out, /Una feature a la vez[\s\S]*max-active/, "por defecto, una a la vez, y dice cómo cambiarlo");

  assert.equal(spec(dir, "max-active", "3").status, 0);
  assert.equal(spec(dir, "start", "2").status, 0);
  r = spec(dir, "start", "3");
  assert.match(r.out, /se solapa con el de 1/, "src/ choca con src/sum.mjs");

  // Fase de tests de las dos a la vez: cada tests-ready congela solo los suyos.
  write(dir, "test/sum.test.mjs", SUM_TESTS);
  write(dir, "test/mul.test.mjs", MUL_TESTS);
  r = spec(dir, "tests-ready", "1");
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(Object.keys(readJson(dir, "spec.json").features[0].frozen_tests), ["test/sum.test.mjs"]);
  r = spec(dir, "tests-ready", "2");
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(Object.keys(readJson(dir, "spec.json").features[1].frozen_tests), ["test/mul.test.mjs"]);

  // El hook permite el scope de cualquiera de las dos, y nada más.
  assert.equal(guard(dir, "src/sum.mjs").status, 0);
  assert.equal(guard(dir, "src/mul.mjs").status, 0);
  assert.match(guard(dir, "src/otro.mjs").stderr, /no lo permite ninguna feature abierta/);
  assert.match(guard(dir, "test/mul.test.mjs").stderr, /congelado de la feature 2/);

  // Implementadas las dos; --verify de la 1 no ve ni commitea lo de la 2.
  write(dir, "src/sum.mjs", SUM_IMPL); markTasks(dir, FEATURE);
  write(dir, "src/mul.mjs", MUL_IMPL); markTasks(dir, MUL);
  r = orch(dir, "--verify", "1");
  assert.equal(r.status, 0, r.out);
  const committed = git(dir, "show", "--name-only", "--format=", "HEAD~1");
  assert.match(committed, /src\/sum\.mjs/);
  assert.doesNotMatch(committed, /mul/, "lo de la feature 2 no entra en el commit de la 1");
  assert.match(git(dir, "status", "--porcelain"), /src\/mul\.mjs/, "y sigue sin commitear");

  // La 2 se cierra después, con lo suyo. La 1 sigue en review_pending (p. ej. esperando una comprobación).
  r = orch(dir, "--verify", "2");
  assert.equal(r.status, 0, r.out);
  assert.match(git(dir, "show", "--name-only", "--format=", "HEAD~1"), /src\/mul\.mjs/);
  const s = readJson(dir, "spec.json");
  assert.deepEqual([s.features[0].status, s.features[1].status], ["review_pending", "review_pending"]);
  assert.equal(git(dir, "status", "--porcelain").trim(), "");
});

test("scope: el dev ajusta el scope de una feature abierta para desbloquear otra, sin reabrir la aprobación", () => {
  const dir = makeRepo();
  const wide = { ...FEATURE, scope: ["src/sum.mjs", "src/**"] };
  addFeatures(dir, [wide, MUL]);
  approveFeature(dir, wide); approveFeature(dir, MUL);
  spec(dir, "max-active", "2");
  spec(dir, "start", "1");
  let r = spec(dir, "start", "2");
  assert.match(r.out, /se solapa[\s\S]*spec\.mjs scope/);
  r = spec(dir, "scope", "2", "src/**");
  assert.match(r.out, /se solaparía con 1/, "un scope que choca no se aplica");
  r = spec(dir, "scope", "1", "src/sum.mjs");
  assert.equal(r.status, 0, r.out);
  const f1 = readJson(dir, "spec.json").features[0];
  assert.deepEqual(f1.scope, ["src/sum.mjs"]);
  assert.equal(f1.spec_approved, true);
  assert.match(read(dir, "spec/1-sum/design.md"), /## Scope ajustado[\s\S]*antes: `src\/sum\.mjs`, `src\/\*\*`/);
  assert.equal(spec(dir, "start", "2").status, 0);
});

test("volver a aprobar conserva las casillas marcadas de tasks.md", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  markTasks(dir, FEATURE);
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "tareas marcadas");
  // Reabrir (answer retira la aprobación) y volver a aprobar.
  assert.match(spec(dir, "answer", "1").out, /se retira la aprobación/);
  spec(dir, "answer", "1");
  assert.equal(spec(dir, "approve", "1").status, 0);
  assert.doesNotMatch(read(dir, "spec/1-sum/tasks.md"), /- \[ \]/);
});

test("el commit de una feature no se lleva los tests a medio escribir de otra en fase testing ni su entrevista", () => {
  const dir = makeRepo();
  const DIV = { ...FEATURE, id: "3", name: "div", scope: ["src/div.mjs"] };
  addFeatures(dir, [FEATURE, DIV]);
  approveFeature(dir, FEATURE); approveFeature(dir, DIV);
  spec(dir, "max-active", "2");
  spec(dir, "start", "1");
  write(dir, "test/sum.test.mjs", SUM_TESTS);
  assert.equal(spec(dir, "tests-ready", "1").status, 0);
  // Otra sesión empieza la 3 y está escribiendo sus tests (aún no congelados, fuera de cualquier scope).
  assert.equal(spec(dir, "start", "3").status, 0);
  write(dir, "test/div.test.mjs", 'import test from "node:test";\ntest("[3/R1] divide", () => { throw new Error("rojo"); });\n');
  write(dir, "src/sum.mjs", SUM_IMPL); markTasks(dir, FEATURE);
  const r = orch(dir, "--verify", "1");
  assert.notEqual(r.status, 0, "la suite ve el test rojo de la 3: los gates ven el árbol entero");
  // Con el test de la 3 apartado del runner (p. ej. aún sin escribir del todo), la 1 cierra y no se lo lleva.
  write(dir, "test/div.test.mjs", 'import test from "node:test";\ntest.skip("[3/R1] divide", () => {});\n');
  const v = orch(dir, "--verify", "1");
  assert.equal(v.status, 0, v.out);
  assert.doesNotMatch(git(dir, "show", "--name-only", "--format=", "HEAD~1"), /div/);
  assert.match(v.out, /Sin commitear \(no son de 1[^\n]*test\/div\.test\.mjs/);
});

test("si un commit falla, el índice queda como estaba (nada añadido por el harness)", async () => {
  const { chmodSync } = await import("node:fs");
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1");
  const { fillInterview, fillCritique } = await import("./helpers.mjs");
  fillInterview(dir, FEATURE); fillCritique(dir, FEATURE); spec(dir, "answer", "1");
  write(dir, "ajeno.txt", "de otra sesión\n"); git(dir, "add", "ajeno.txt"); // ya estaba en el índice
  write(dir, ".git/hooks/pre-commit", "#!/bin/sh\nexit 1\n"); chmodSync(join(dir, ".git/hooks/pre-commit"), 0o755);
  const r = spec(dir, "approve", "1");
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /el índice queda como estaba/);
  assert.deepEqual(git(dir, "diff", "--cached", "--name-only").trim().split("\n"), ["ajeno.txt"], "solo lo que ya estaba");
});
