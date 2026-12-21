import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { makeRepo, addFeatures, approveFeature, fillInterview, fillCritique, markTasks, spec, orch, git, write, read, readJson, exists, FEATURE, SUM_TESTS, SUM_IMPL, node, BIN, sh } from "./helpers.mjs";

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

test("answer exige una crítica adversarial vigente, sin ❓ y ligada a criterios; approve la enseña", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1");
  fillInterview(dir, FEATURE);
  let r = spec(dir, "answer", "1");
  assert.match(r.out, /Falta la crítica adversarial/);
  assert.match(r.out, /No la escribas tú/);

  fillCritique(dir, FEATURE, ["❓ [R2] ¿qué pasa con NaN?"]);
  assert.match(spec(dir, "answer", "1").out, /Pendiente: ❓ \[R2\]/);
  fillCritique(dir, FEATURE, ["⚠️ suposición sin criterio"]); // la plantilla ya existe: se reescribe a mano
  const p = ".harness/interviews/1-sum.critique.md";
  write(dir, p, read(dir, p).replace(/^- ❓ \[R2\][^\n]*/m, "- ⚠️ suposición sin criterio"));
  assert.match(spec(dir, "answer", "1").out, /Formato no válido/);
  write(dir, p, read(dir, p).replace("- ⚠️ suposición sin criterio", "- ⚠️ [R9] suposición: no existe"));
  assert.match(spec(dir, "answer", "1").out, /Criterio inexistente \(R9/);
  write(dir, p, read(dir, p).replace("- ⚠️ [R9] suposición: no existe", "- ✅ sin ambigüedades bloqueantes: ok"));
  assert.match(spec(dir, "answer", "1").out, /mínimo 20 caracteres/);
  write(dir, p, read(dir, p).replace("- ✅ sin ambigüedades bloqueantes: ok", "- ⚠️ [R2] suposición: NaN cuenta como número"));

  r = spec(dir, "answer", "1");
  assert.match(r.out, /spec_ready/, r.out);
  r = spec(dir, "approve", "1");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Suposiciones que apruebas:\n\s+⚠️ \[R2\] suposición: NaN cuenta como número/);
  assert.match(read(dir, "spec/1-sum/design.md"), /NaN cuenta como número/);
  assert.match(read(dir, "spec/1-sum/critique.md"), /acceptance_hash: sha256:/);
  assert.match(read(dir, "docs/DECISIONS.md"), /Suposiciones aceptadas/);
});

test("si el acceptance cambia después de la crítica, caduca; critique archiva la ronda y pide otra", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1");
  fillInterview(dir, FEATURE);
  fillCritique(dir, FEATURE);
  const ip = ".harness/interviews/1-sum.md";
  write(dir, ip, read(dir, ip).replace("sum(a, b) devuelve a + b", "sum(a, b) devuelve a + b redondeado a 2 decimales"));
  let r = spec(dir, "answer", "1");
  assert.match(r.out, /otra versión del acceptance/);
  r = spec(dir, "critique", "1");
  assert.match(r.out, /ronda anterior queda en .*critique-1\.md/);
  assert.ok(exists(dir, ".harness/interviews/1-sum.critique-1.md"));
  assert.match(read(dir, ".harness/interviews/1-sum.critique.md"), /redondeado a 2 decimales/);
  assert.match(spec(dir, "answer", "1").out, /Pendiente/, "la crítica nueva empieza vacía");
  fillCritique(dir, FEATURE);
  assert.match(spec(dir, "answer", "1").out, /spec_ready/);
  // Editar el acceptance entre answer y approve también lo pilla approve.
  write(dir, ip, read(dir, ip).replace("redondeado a 2 decimales", "redondeado"));
  const s = readJson(dir, "spec.json"); s.features[0].acceptance[0] = "cambiado a mano"; write(dir, "spec.json", JSON.stringify(s));
  r = spec(dir, "approve", "1");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /crítica adversarial no es válida/);
});

test("la crítica converge: ronda 2 solo verifica, no hay ronda 3 y el dev sella", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1");
  fillInterview(dir, FEATURE);
  fillCritique(dir, FEATURE, ["❓ [R2] ¿NaN?", "❓ [R1] ¿decimales?"]);
  const ip = ".harness/interviews/1-sum.md", cp = ".harness/interviews/1-sum.critique.md";
  const edit = (from, to) => write(dir, ip, read(dir, ip).replace(from, to));

  // Aceptar propuestas como ⚠️ sin tocar el acceptance: answer pasa, sin otra ronda.
  write(dir, cp, read(dir, cp).replace("- ❓ [R2] ¿NaN?", "- ⚠️ [R2] suposición: NaN es número").replace("- ❓ [R1] ¿decimales?", "- ⚠️ [R1] menor: se admiten decimales"));
  assert.match(spec(dir, "answer", "1").out, /spec_ready/);

  // Reescribir el acceptance abre la ronda 2, de verificación, con los puntos anteriores.
  edit("devuelve a + b", "devuelve a + b (decimales incluidos)");
  let r = spec(dir, "critique", "1");
  assert.match(r.out, /ronda 2 de 2/);
  assert.match(r.out, /VERIFICACIÓN/);
  assert.match(read(dir, cp), /## Ronda 2: verificación[\s\S]*⚠️ \[R2\] suposición: NaN es número/);
  fillCritique(dir, FEATURE, ["✅ [R1] resuelta: decimales incluidos en R1"]);
  assert.match(spec(dir, "answer", "1").out, /spec_ready/);

  // Otro cambio: no hay ronda 3.
  edit("(decimales incluidos)", "(decimales y negativos)");
  r = spec(dir, "critique", "1");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /No se lanza otra/);
  assert.match(spec(dir, "answer", "1").out, /critique 1 --sellar/);

  // Sellar: no con ❓ abiertos; sí cuando todo está decidido. approve lo enseña.
  write(dir, cp, read(dir, cp).replace("- ✅ [R1] resuelta: decimales incluidos en R1", "- ❓ [R1] ¿negativos?"));
  assert.match(spec(dir, "critique", "1", "--sellar").out, /No se puede sellar[\s\S]*Pendiente/);
  write(dir, cp, read(dir, cp).replace("- ❓ [R1] ¿negativos?", "- ✅ [R1] resuelta: negativos incluidos en R1"));
  r = spec(dir, "critique", "1", "--sellar");
  assert.equal(r.status, 0, r.out);
  assert.match(read(dir, cp), /^sellada: .* el crítico no revisó esos cambios/m);
  assert.match(spec(dir, "answer", "1").out, /spec_ready/);
  r = spec(dir, "approve", "1");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /sellada:/);
});

test("upgrade instala los subagentes sdd-* de Claude Code a partir de los roles", () => {
  const dir = makeRepo();
  for (const r of ["spec-critic", "test-author", "diff-reviewer"]) {
    const md = read(dir, `.claude/agents/sdd-${r}.md`);
    assert.match(md, new RegExp(`^---\\nname: sdd-${r}\\ndescription: .+\\ntools: .+\\n---`));
  }
  assert.match(read(dir, ".claude/agents/sdd-spec-critic.md"), /tools: Read, Grep, Glob, Write, Edit\n/);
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

  // tasks-complete: sin marcar las tareas, --verify no pasa (y dice cuáles faltan).
  write(dir, "src/sum.mjs", SUM_IMPL);
  let v = orch(dir, "--verify", "1");
  assert.notEqual(v.status, 0);
  assert.match(v.out, /Gate fallido: tasks-complete[\s\S]*Tareas sin marcar[\s\S]*\[1\/R1\]/);
  markTasks(dir, FEATURE);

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

test("tests-ready ignora un upgrade del harness sin commitear y orienta con test-patterns / test-support", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  write(dir, "HARNESS.md", read(dir, "HARNESS.md") + "\n<!-- upgrade -->\n");
  write(dir, ".harness/spec.mjs", read(dir, ".harness/spec.mjs") + "\n// upgrade\n");
  write(dir, "checks/sum_test.mjs", SUM_TESTS.replace("../src", "../src"));
  write(dir, "fixtures/data.json", "{}");
  let r = spec(dir, "tests-ready", "1");
  assert.match(r.out, /Parecen tests[\s\S]*checks\/sum_test\.mjs/);
  assert.doesNotMatch(r.out, /HARNESS\.md/, "los ficheros del harness no cuentan");
  assert.match(r.out, /Fuera de los patrones de test: fixtures\/data\.json\. /, "solo el fixture, no .harness/spec.mjs");
  assert.match(r.out, /test-support 1 <ruta>/);
  assert.equal(spec(dir, "test-patterns", "**/*_test.mjs").status, 0);
  assert.equal(spec(dir, "test-support", "1", "fixtures/**").status, 0);
  r = spec(dir, "tests-ready", "1");
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(Object.keys(readJson(dir, "spec.json").features[0].frozen_tests), ["checks/sum_test.mjs"]);
});

test("repo con varios lenguajes: test-cmd por tipo de fichero, rojo correcto y gate acceptance en --verify", () => {
  const dir = makeRepo();
  // Como FABntasy: la suite del repo (aquí `node --test`) no recoge estos tests (*.check.mjs ≈ tests de Python).
  const cfg = readJson(dir, ".harness/gates.config.json"); delete cfg.testFileCmd; write(dir, ".harness/gates.config.json", JSON.stringify(cfg, null, 2) + "\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "sin testFileCmd");
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  assert.equal(spec(dir, "test-patterns", "**/*.check.mjs").status, 0);
  spec(dir, "start", "1");
  write(dir, "checks/sum.check.mjs", SUM_TESTS);
  let r = spec(dir, "tests-ready", "1");
  assert.match(r.out, /PASAN sin implementación/, "con la suite entera, no los ve y parecen verdes");

  r = spec(dir, "test-cmd", "**/*.check.mjs", "node --test {files}");
  assert.equal(r.status, 0, r.out);
  assert.equal(readJson(dir, ".harness/gates.config.json").testFileCmds["**/*.check.mjs"], "node --test {files}");
  r = spec(dir, "tests-ready", "1");
  assert.equal(r.status, 0, r.out);

  markTasks(dir, FEATURE);
  // Implementación mal hecha: la suite del repo pasa (no ve los tests), pero el gate acceptance los ejecuta.
  write(dir, "src/sum.mjs", SUM_IMPL.replace("a + b", "a - b"));
  r = orch(dir, "--verify", "1");
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /Gate fallido: acceptance/);
  write(dir, "src/sum.mjs", SUM_IMPL);
  r = orch(dir, "--verify", "1");
  assert.equal(r.status, 0, r.out);
  assert.match(read(dir, "progress/review_sum.md"), /- \[x\] acceptance/);
});

test("tests-ready encuentra los tests aunque se hayan commiteado después de start (p. ej. con un upgrade)", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  write(dir, "test/sum.test.mjs", SUM_TESTS);
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: upgrade (con git add -A)");
  write(dir, "docs/nota.md", "otro commit encima\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: otro commit");
  let r = spec(dir, "tests-ready", "1");
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(Object.keys(readJson(dir, "spec.json").features[0].frozen_tests), ["test/sum.test.mjs"]);
});

test("feature empezada con una versión anterior (sin start_commit): usa el commit de su approve", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  const s = readJson(dir, "spec.json"); delete s.features[0].start_commit; write(dir, "spec.json", JSON.stringify(s, null, 2) + "\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "estado");
  write(dir, "test/sum.test.mjs", SUM_TESTS);
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "tests commiteados");
  const r = spec(dir, "tests-ready", "1");
  assert.equal(r.status, 0, r.out);
});

test("un gate sin cmd que no es integrado falla con un mensaje claro (antes: run(undefined) sin salida)", () => {
  const dir = makeRepo();
  const cfg = readJson(dir, ".harness/gates.config.json");
  cfg.gates.unshift({ name: "gate-fantasma", blocking: true });
  write(dir, ".harness/gates.config.json", JSON.stringify(cfg, null, 2) + "\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "gate fantasma");
  addFeatures(dir, [{ ...FEATURE, sdd: false, spec_approved: true }]);
  const r = orch(dir, "--verify", "1");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /El gate "gate-fantasma" no tiene "cmd" y no es un gate integrado/);
  assert.match(node(dir, BIN, "doctor").out, /gate gate-fantasma: sin "cmd"/);
});

test("enmienda de un test congelado mal escrito: el dev la abre, se corrige, --verify espera y queda el diff", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  // Test congelado con un fallo propio: espera 6 en vez de 5 (como el "as never" que rompe el typecheck).
  write(dir, "test/sum.test.mjs", SUM_TESTS.replace("sum(2, 3), 5", "sum(2, 3), 6"));
  assert.equal(spec(dir, "tests-ready", "1").status, 0);
  write(dir, "src/sum.mjs", SUM_IMPL); markTasks(dir, FEATURE);
  assert.match(orch(dir, "--verify", "1").out, /Gate fallido: test/, "la implementación correcta no pasa por culpa del test");

  const guard = () => sh(dir, process.execPath, [".harness/hooks/guard.mjs"], JSON.stringify({ cwd: dir, tool_input: { file_path: join(dir, "test/sum.test.mjs") } }));
  assert.match(guard().stderr, /amend-tests 1 "motivo"/, "sin enmienda, el hook bloquea y dice cómo pedirla");
  assert.match(spec(dir, "amend-tests", "1", "corto").out, /mínimo 10 caracteres/);
  let r = spec(dir, "amend-tests", "1", "el test espera 6 para 2+3; el spec dice a + b");
  assert.equal(r.status, 0, r.out);
  assert.equal(guard().status, 0, "con la enmienda abierta, se puede editar");
  assert.match(orch(dir, "--verify", "1").out, /enmienda de tests abierta/);

  write(dir, "test/sum.test.mjs", SUM_TESTS);
  r = spec(dir, "amend-tests", "1", "--cerrar");
  assert.equal(r.status, 0, r.out);
  const log = read(dir, "progress/test-amendments_sum.md");
  assert.match(log, /Motivo: el test espera 6 para 2\+3/);
  assert.match(log, /- .*sum\(2, 3\), 6\)[\s\S]*\+ .*sum\(2, 3\), 5\)/);
  assert.equal(guard().status, 2, "vuelve a estar congelado");
  r = orch(dir, "--verify", "1");
  assert.equal(r.status, 0, r.out);
  assert.equal(readJson(dir, "spec.json").features[0].test_amendments, 1);
});

test("--confirmado: el agente ejecuta una decisión del dev y queda registrada (sin ensuciar los argumentos)", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1"); fillInterview(dir, FEATURE); fillCritique(dir, FEATURE); spec(dir, "answer", "1");
  let r = spec(dir, "approve", "1", "--confirmado", "sí, apruébala con esas suposiciones");
  assert.equal(r.status, 0, r.out);
  assert.match(read(dir, "progress/dev-confirmations.md"), /spec\.mjs approve 1` · dev: «sí, apruébala con esas suposiciones»/);
  r = spec(dir, "shelve", "1", "no toca esta semana, primero el móvil", "--confirmado", "sí, apártala");
  assert.equal(r.status, 0, r.out);
  assert.equal(readJson(dir, "spec.json").features[0].shelved_reason, "no toca esta semana, primero el móvil", "el --confirmado no se cuela en el motivo");
  assert.equal(git(dir, "status", "--porcelain").trim(), "", "todo commiteado");
  assert.match(spec(dir, "approve", "1", "--confirmado").out, /necesita lo que dijo el dev/);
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
