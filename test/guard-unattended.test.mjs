import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { makeRepo, addFeatures, approveFeature, spec, orch, sh, git, write, readJson, FEATURE, SUM_TESTS, SUM_IMPL } from "./helpers.mjs";

function guard(dir, file) {
  const r = sh(dir, process.execPath, [".harness/hooks/guard.mjs"], JSON.stringify({ tool_name: "Edit", cwd: dir, tool_input: { file_path: join(dir, file) } }));
  return r;
}

test("guard: protege spec.json y el harness; sin feature en curso solo memoria", () => {
  const dir = makeRepo();
  assert.equal(guard(dir, "spec.json").status, 2);
  assert.equal(guard(dir, ".harness/gates.config.json").status, 2);
  assert.equal(guard(dir, ".harness/interviews/1-x.md").status, 0);
  assert.equal(guard(dir, "docs/DECISIONS.md").status, 0);
  const r = guard(dir, "src/app.mjs");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /No hay feature en curso/);
  assert.equal(guard(dir, "../fuera.txt").status, 0, "fuera del repo no es asunto del hook");
});

test("guard: testing solo tests; in_progress scope y tests congelados intocables", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  assert.equal(guard(dir, "test/sum.test.mjs").status, 0);
  assert.match(guard(dir, "src/sum.mjs").stderr, /fase de tests/);
  write(dir, "test/sum.test.mjs", SUM_TESTS);
  assert.equal(spec(dir, "tests-ready", "1").status, 0);
  assert.equal(guard(dir, "src/sum.mjs").status, 0);
  assert.match(guard(dir, "test/sum.test.mjs").stderr, /congelado/);
  assert.match(guard(dir, "src/otro.mjs").stderr, /fuera del scope/);
});

test("guard: modo warn avisa sin bloquear", () => {
  const dir = makeRepo();
  const s = readJson(dir, "spec.json"); s.rules.guard = "warn"; write(dir, "spec.json", JSON.stringify(s));
  const r = guard(dir, "src/app.mjs");
  assert.equal(r.status, 0);
  assert.match(r.stderr, /No hay feature en curso/);
});

test("modo desatendido: fase de tests y de implementación con agentes separados, para en review_pending", () => {
  const dir = makeRepo();
  addFeatures(dir, [FEATURE, { ...FEATURE, id: "2", name: "otra", scope: ["src/otra.mjs"] }]);
  approveFeature(dir, FEATURE);
  approveFeature(dir, { ...FEATURE, id: "2", name: "otra" });
  // Agente falso: según el rol del prompt escribe los tests o la implementación.
  const agent = join(dir, "..", `agent-${Date.now()}.mjs`);
  writeFileSync(agent, `import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const prompt = readFileSync(0, "utf8");
if (prompt.includes("Escribe SOLO tests")) { mkdirSync("test", { recursive: true }); writeFileSync("test/sum.test.mjs", ${JSON.stringify(SUM_TESTS)}); }
else {
  mkdirSync("src", { recursive: true }); writeFileSync("src/sum.mjs", ${JSON.stringify(SUM_IMPL)});
  const t = "spec/1-sum/tasks.md"; writeFileSync(t, readFileSync(t, "utf8").replace(/^(\\s*[-*]) \\[ \\]/gm, "$1 [x]"));
}
`);
  const r = sh(dir, process.execPath, [".harness/orchestrator.mjs"], "");
  assert.notEqual(r.status, 0, "sin HARNESS_AGENT_CMD falla");
  assert.equal(readJson(dir, "spec.json").features[0].status, "spec_ready", "y sin tocar el estado");
  const r2 = sh(dir, process.execPath, [".harness/orchestrator.mjs"], "", { HARNESS_AGENT_CMD: `"${process.execPath}" "${agent}"` });
  assert.equal(r2.status, 0, r2.out);
  const s = readJson(dir, "spec.json");
  assert.equal(s.features[0].status, "review_pending");
  assert.equal(s.features[1].status, "spec_ready", "una feature a la vez: la 2 espera");
  assert.match(git(dir, "log", "--format=%s"), /feat\(sum\)/);
});

test("guard: el resto de .harness/ es del repo y sigue las fases; settings.json y los sdd-* están protegidos", () => {
  const dir = makeRepo();
  addFeatures(dir, [{ ...FEATURE, scope: [".harness/s396.py"] }]);
  approveFeature(dir, FEATURE);
  spec(dir, "start", "1");
  assert.equal(guard(dir, ".harness/tests/test_s396.py").status, 0, "test en .harness/tests encaja con **/test_*.py");
  assert.equal(guard(dir, ".harness/s396.py").status, 2, "en testing, el script aún no");
  for (const p of [".claude/settings.json", ".claude/agents/sdd-spec-critic.md", ".harness/common.mjs", ".harness/hooks/guard.mjs"]) {
    assert.equal(guard(dir, p).status, 2, p);
  }
  write(dir, ".harness/tests/test_s396.py", "def test_x():\n    assert False  # [1/R1] [1/R2]\n");
  const s = readJson(dir, ".harness/gates.config.json"); void s;
});
