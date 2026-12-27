// Cierre de features (--verify) y modo desatendido. Gates deterministas, commit y memoria en progress/.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { loadSpec, saveSpec, git, commit, pendingDeps, otherActive, readGatesConfig, changedFiles, ownFiles, activeFeatures, maxActive } from "./common.mjs";
import { loadState, saveState } from "./state.mjs";
import { runGates } from "./gates.mjs";
import { buildInitialPrompt, buildRetryPrompt, buildTestPrompt, buildTestRetryPrompt } from "./prompt.mjs";
import { runAgent } from "./runner.mjs";
import { interviewPath, parseAnswers, answersHash } from "./interview.mjs";
import { testsReady, restoreFrozen } from "./testfirst.mjs";
import { startFeature } from "./spec.mjs";

const DRY = process.argv.includes("--dry-run");
const VERIFY_AT = process.argv.indexOf("--verify");
const VERIFY_ID = VERIFY_AT === -1 ? null : process.argv[VERIFY_AT + 1];
if (VERIFY_AT !== -1 && !VERIFY_ID) { console.error("Uso: node .harness/orchestrator.mjs --verify <id>"); process.exit(1); }
const PRI = { P0: 0, P1: 1, P2: 2, P3: 3 };
const PDIR = "progress";

function approvalStale(f) {
  if (f.sdd === false || !f.answers_hash) return false;
  try { return answersHash(parseAnswers(readFileSync(interviewPath(f), "utf8"))) !== f.answers_hash; } catch { return false; }
}
const byPriority = (a, b) => (PRI[a.priority] ?? 9) - (PRI[b.priority] ?? 9);

function attemptsTable(attempts) {
  const rows = attempts.map((a) => {
    const fg = a.verdict?.passed ? "—" : (String(a.verdict?.failureOutput || "").match(/Gate fallido: ([^\n]+)/)?.[1] ?? "?");
    return `| ${a.attempt} | ${a.verdict?.passed ? "OK" : "FALLO"} | ${fg} | ${a.tts != null ? a.tts.toFixed(1) : "?"} |`;
  }).join("\n");
  return `| intento | resultado | gate fallido | tts(s) |\n|--:|--|--|--:|\n${rows}`;
}

function writeReview(task, attempts) {
  const last = attempts.at(-1)?.verdict;
  const passed = last?.passed === true;
  const failed = passed ? null : (String(last?.failureOutput || "").match(/Gate fallido: ([^\n]+)/)?.[1] ?? null);
  const names = [...(task.frozen_tests ? ["frozen-tests"] : []), ...readGatesConfig().gates.flatMap((g) => g.name === "test" && task.frozen_tests ? ["test", "acceptance"] : [g.name])];
  const i = failed ? names.indexOf(failed) : names.length;
  const rows = names.map((n, idx) => passed || idx < i ? `- [x] ${n}` : idx === i ? `- [ ] ${n} ← falló` : `- [ ] ${n} (no ejecutado)`);
  const L = [`# Review · ${task.id} · ${task.title}`, "", "## Veredicto", "",
    passed ? `APPROVED → \`${task.status}\`.` : `BLOCKED tras ${attempts.length} intento(s).`, "", "## Checkpoints — gates", "", ...rows, ""];
  if (task.sdd !== false) {
    const sd = `spec/${task.id}-${task.name}`;
    L.push("## Checkpoints — SDD", "", ...["requirements", "design", "tasks"].map((f) => `- [${existsSync(`${sd}/${f}.md`) ? "x" : " "}] ${sd}/${f}.md`));
    if (task.frozen_tests) L.push(`- [x] tests de aceptación en rojo y congelados (${Object.keys(task.frozen_tests).length})`);
    L.push("");
    if (task.status === "review_pending") {
      const rules = loadSpec().rules;
      L.push("## Pendiente", "",
        `- [ ] Revisión del diff con contexto limpio (\`sdd-diff-reviewer\`) → \`progress/diffreview_${task.name}.md\``,
        ...(rules.require_proof ? [`- [ ] Prueba usando la app (\`sdd-verifier\`) → \`progress/proof_${task.name}.md\``] : []),
        ...(rules.break_review ? [`- [ ] Enjambre que intenta romperlo (\`sdd-breaker\`, varios en paralelo) → \`progress/breakreview_${task.name}.md\``] : []),
        ...(!rules.require_proof ? ["- [ ] Smoke test humano"] : []), "");
    }
  }
  if (!passed) L.push("## Detalle del fallo", "", "```", String(last?.failureOutput || "").slice(0, 2000), "```", "");
  writeFileSync(`${PDIR}/review_${task.name}.md`, L.join("\n") + "\n");
}

function writeProgress(task, state, branch, agent) {
  mkdirSync(PDIR, { recursive: true });
  const attempts = state.tasks[task.id]?.attempts ?? [];
  const ts = new Date().toISOString();
  const table = attemptsTable(attempts);
  const impl = `${PDIR}/impl_${task.name}.md`;
  const prior = existsSync(impl) ? readFileSync(impl, "utf8") : `# Implementación · ${task.id} · ${task.title}\n`;
  writeFileSync(impl, `${prior}\n## ${ts} — estado: ${task.status}\n\n- agente: ${agent} · rama: \`${branch}\` · intentos: ${attempts.length}\n\n${table}\n`);
  const next = task.status === "review_pending"
    ? `Revisión del diff (rol diff-reviewer) → \`progress/diffreview_${task.name}.md\`, smoke test y \`node .harness/spec.mjs done ${task.id}\` (o \`git revert\`).`
    : task.status === "blocked" ? `Revisar \`${impl}\`, ajustar spec o repo y reintentar.` : "Feature cerrada. Continúa con la siguiente en cola.";
  writeFileSync(`${PDIR}/current.md`, ["# Sesión actual", "", `Feature: **${task.id} · ${task.name}** — estado: \`${task.status}\`.`, "",
    `- agente: ${agent}`, `- rama: \`${branch}\``, `- intentos: ${attempts.length}`, "", "## Siguiente acción", "", `- ${next}`, "", "## Último resultado", "", table, ""].join("\n"));
  const hist = `${PDIR}/history.md`;
  const h0 = existsSync(hist) ? readFileSync(hist, "utf8") : "# Historial de sesiones\n";
  writeFileSync(hist, `${h0}\n## ${ts} — #${task.id} ${task.name} → ${task.status}\n- ${attempts.length} intento(s) · agente ${agent}\n`);
  writeReview(task, attempts);
  commit([PDIR, "spec.json"], `docs(progress): #${task.id} ${task.name} → ${task.status}`);
}

function record(state, id, entry) { state.tasks[id] ??= { attempts: [] }; state.tasks[id].attempts.push(entry); }

// Commitea solo lo de esta feature: lo que reclama otra feature abierta en paralelo se queda sin commitear.
function commitFeature(task, spec) {
  const all = changedFiles();
  const files = ownFiles(spec, task, all);
  const left = all.filter((p) => !files.includes(p));
  if (files.length) commit(files, `feat(${task.name}): ${task.objective ?? task.title ?? task.name}`);
  if (left.length) console.log(`  Sin commitear (no son de ${task.id}: otras features, otra sesión o cambios tuyos): ${left.join(", ")}`);
}

function finishPassed(task, branch, spec) {
  commitFeature(task, spec);
  task.status = task.sdd === false ? "done" : "review_pending";
  if (task.status === "review_pending") {
    console.log(`Feature ${task.id} commiteada en '${branch}' → review_pending.`);
    console.log(`  Siguiente: revisión del diff con contexto limpio (rol .harness/roles/diff-reviewer.md) → progress/diffreview_${task.name}.md, smoke test y spec.mjs done ${task.id}`);
  } else console.log(`Feature ${task.id} (sdd:false) commiteada → done.`);
}

async function verify(spec, state, branch) {
  const task = spec.features.find((f) => String(f.id) === String(VERIFY_ID));
  if (!task) throw new Error(`La feature ${VERIFY_ID} no existe.`);
  if (task.spec_approved !== true) throw new Error(`La feature ${VERIFY_ID} no está aprobada.`);
  if (approvalStale(task)) throw new Error(`La entrevista de ${VERIFY_ID} cambió tras aprobar: el dev tiene que volver a aprobar.`);
  if (task.status === "testing") throw new Error(`La feature ${VERIFY_ID} está en testing: cierra antes la fase de tests con spec.mjs tests-ready ${VERIFY_ID}.`);
  if (task.test_amend) throw new Error(`La feature ${VERIFY_ID} tiene una enmienda de tests abierta (${task.test_amend.reason}). Ciérrala con: spec.mjs amend-tests ${VERIFY_ID} --cerrar`);
  // Compatibilidad: features aprobadas antes de test-first (o sdd:false) se pueden verificar sin `start` explícito.
  if (["pending", "spec_ready"].includes(task.status) && !task.test_first) startFeature(spec, task);
  if (task.status !== "in_progress") throw new Error(`La feature ${VERIFY_ID} está en ${task.status}: --verify espera in_progress (spec.mjs start ${VERIFY_ID}).`);
  const t0 = Date.now();
  const verdict = await runGates(task);
  record(state, task.id, { attempt: (state.tasks[task.id]?.attempts.length ?? 0) + 1, verdict, tts: (Date.now() - t0) / 1000 });
  saveState(state);
  if (!verdict.passed) {
    saveSpec(spec);
    console.error(`Gates fallidos para ${task.id} ${task.name}. Corrige y reintenta con --verify ${task.id}.\n${verdict.failureOutput}`);
    process.exit(1);
  }
  saveSpec(spec);
  finishPassed(task, branch, spec);
  saveSpec(spec);
  writeProgress(task, state, branch, "sesión");
}

async function unattended(spec, state, branch) {
  if (!process.env.HARNESS_AGENT_CMD) throw new Error("Modo desatendido sin HARNESS_AGENT_CMD. En tu sesión: spec.mjs start <id> → tests-ready <id> → orchestrator.mjs --verify <id>. Para ver la cola: --dry-run.");
  if (git(["status", "--porcelain"]).trim()) throw new Error("Working tree no limpio. Commitea o descarta los cambios antes del modo desatendido.");
  const maxAttempts = spec.rules.max_attempts ?? 3;
  const queue = spec.features.filter((f) => f.spec_approved === true && ["pending", "spec_ready"].includes(f.status) && !approvalStale(f)).sort(byPriority);
  for (const task of queue) {
    try { startFeature(spec, task); } catch (e) { console.log(`Salto ${task.id}: ${e.message}`); continue; }
    saveSpec(spec);
    let ok = false;
    if (task.status === "testing") {
      let problems = null;
      for (let attempt = 1; attempt <= maxAttempts && task.status === "testing"; attempt++) {
        runAgent(problems ? buildTestRetryPrompt(task, problems, attempt) : buildTestPrompt(task), { write: true });
        const res = testsReady(spec, task);
        if (!res.ok) problems = res.problems;
      }
      if (task.status === "testing") { task.status = "blocked"; console.error(`⚠️  BLOCKED en la fase de tests: ${task.id}\n${(problems ?? []).join("\n")}`); }
      saveSpec(spec);
    }
    if (task.status === "in_progress") {
      let lastFailure = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const t0 = Date.now();
        runAgent(lastFailure ? buildRetryPrompt(task, lastFailure, attempt) : buildInitialPrompt(task), { write: true });
        const verdict = await runGates(task);
        record(state, task.id, { attempt, verdict, tts: (Date.now() - t0) / 1000 });
        if (verdict.passed) { saveSpec(spec); finishPassed(task, branch, spec); ok = true; break; }
        lastFailure = verdict.failureOutput;
        if (attempt < maxAttempts) { git(["reset", "-q", "--hard", "HEAD"]); git(["clean", "-fdq"]); restoreFrozen(task); }
      }
      if (!ok) { task.status = "blocked"; console.error(`⚠️  BLOCKED: ${task.id} ${task.name} falló ${maxAttempts} veces.\n${lastFailure ?? ""}`); }
    }
    saveState(state);
    saveSpec(spec);
    writeProgress(task, state, branch, "externo");
    if (activeFeatures(spec).length >= maxActive(spec)) { console.log(`Límite de features abiertas (${maxActive(spec)}) alcanzado: paro aquí hasta que revises y cierres.`); break; }
  }
}

function dryRun(spec) {
  const approved = spec.features.filter((f) => f.spec_approved === true && ["pending", "spec_ready"].includes(f.status)).sort(byPriority);
  const ready = approved.filter((f) => !pendingDeps(spec, f).length && !approvalStale(f));
  const active = spec.features.filter((f) => ["testing", "in_progress", "review_pending"].includes(f.status));
  const max = maxActive(spec);
  if (active.length || max > 1) console.log(`En curso (${active.length}/${max === Infinity ? "∞" : max}): ${active.map((f) => `${f.id} (${f.status})`).join(", ") || "ninguna"}`);
  console.log(`Cola (aprobadas y listas): ${ready.length}`);
  ready.forEach((f) => console.log(`  - [${f.priority ?? "-"}] ${f.id} ${f.name}${f.sdd === false ? " (sdd:false)" : ""}`));
  const waitingDeps = approved.filter((f) => pendingDeps(spec, f).length);
  if (waitingDeps.length) console.log(`Esperando dependencias: ${waitingDeps.map((f) => `${f.id} (← ${pendingDeps(spec, f).join(", ")})`).join(", ")}`);
  const stale = approved.filter(approvalStale);
  if (stale.length) console.log(`Aprobación caducada (la entrevista cambió): ${stale.map((f) => f.id).join(", ")}`);
  const waiting = spec.features.filter((f) => f.sdd !== false && f.status === "spec_ready" && !f.spec_approved);
  if (waiting.length) console.log(`Esperando aprobación: ${waiting.map((f) => f.id).join(", ")}`);
  const shelved = spec.features.filter((f) => f.status === "shelved");
  if (shelved.length) console.log(`Apartadas (shelved, fuera de la cola): ${shelved.map((f) => f.id).join(", ")}`);
  const postponed = spec.features.filter((f) => f.status === "postponed");
  if (postponed.length) { console.log("Pospuestas (postponed, fuera de la cola, esperan su disparador):"); postponed.forEach((f) => console.log(`  - ${f.id}: ${f.postponed_trigger ?? "(sin disparador)"}`)); }
}

async function main() {
  const spec = loadSpec();
  if (DRY) return dryRun(spec);
  const state = loadState();
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (VERIFY_ID) return verify(spec, state, branch);
  return unattended(spec, state, branch);
}
main().catch((e) => { console.error(`❌ ${e.message}`); process.exit(1); });
