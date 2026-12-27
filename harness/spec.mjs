// CLI del ciclo de vida de una feature. Determinista: no lanza ningún LLM.
import { writeFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileHash, loadSpec, saveSpec, feature, commit, pendingDeps, otherActive, activeFeatures, maxActive, scopesOverlap, changedFiles, matchesAny, git } from "./common.mjs";
import { readInterview, writeInterview, renderInterview, interviewPath, answersHash, ADV_PLACEHOLDER } from "./interview.mjs";
import { testsReady as checkTestsReady, restoreFrozen, clearFrozen, reqTag, snapshot, frozenContents, untracedRequirements } from "./testfirst.mjs";
import { prepareCritique, validateCritique, critiquePath, acceptanceHash, sealCritique } from "./critique.mjs";

const SPECDIR = "spec";
export const DIMENSIONS = ["data_model", "error_states", "edge_cases", "auth_secrets", "external_contracts", "ui_states", "rollback_compat", "tests"];

// Pregunta base por dimensión: el agente de la sesión la sustituye por una concreta.
const DIM_PROMPTS = {
  data_model: "¿Qué datos, tipos o esquemas cambian o se crean, y quién es su fuente de verdad?",
  error_states: "¿Qué puede fallar y qué ve o hace el sistema en cada caso?",
  edge_cases: "¿Qué entradas límite, vacías o concurrentes hay que contemplar?",
  auth_secrets: "¿Qué credenciales, permisos o secretos intervienen y dónde viven?",
  external_contracts: "¿Qué contratos con APIs, paquetes o servicios externos se tocan o se exponen?",
  ui_states: "¿Qué estados de interfaz (carga, vacío, error) cambian?",
  rollback_compat: "¿Cómo se revierte y qué compatibilidad hacia atrás hay que mantener?",
  tests: "¿Qué pruebas demuestran cada criterio de aceptación?",
};

function parseNumberedSection(md, heading) {
  if (!md) return [];
  const body = (md.split(`## ${heading}`)[1] || "").split("\n## ")[0];
  const items = [];
  let current = null;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const n = line.match(/^\d+\.\s+(.*)$/);
    if (n) { if (current) items.push(current.trim()); current = n[1]; } else if (current) current += ` ${line}`;
  }
  if (current) items.push(current.trim());
  return items;
}
function parseScopeSection(md) {
  if (!md) return [];
  const body = (md.split("## Scope propuesto")[1] || "").split("\n## ")[0];
  return body.split("\n").map((l) => l.trim().match(/^-\s+`?([^`]+)`?$/)?.[1]?.trim()).filter(Boolean);
}

function dimList(intv, dims) {
  if (!intv?.dimensions) return [];
  return dims.filter((d) => intv.dimensions[d] && (intv.dimensions[d].notes || intv.dimensions[d].addressed))
    .map((d) => `- **${d}:** ${intv.dimensions[d].notes || "ok"}`);
}

// Spec aprobado → spec/<id>-<name>/{requirements,design,tasks}.md
function writeSpecFolder(f, intv, crit) {
  const dir = `${SPECDIR}/${f.id}-${f.name}`;
  mkdirSync(dir, { recursive: true });
  const meta = `- name: \`${f.name}\` · priority: ${f.priority ?? "-"} · sdd: ${f.sdd === false ? "false" : "true"} · test-first: ${f.test_first ? "sí" : "no"}\n- aprobado por: ${f.approved_by} · ${f.approved_at}`;

  const req = [`# ${f.id} · ${f.title} — Requisitos`, "", meta, "", "## Contexto", "", f.description ?? "", ""];
  if (f.acceptance?.length) { req.push("## Requisitos funcionales", ""); f.acceptance.forEach((a, i) => req.push(`R${i + 1}. ${a}`)); req.push(""); }
  const cons = dimList(intv, ["error_states", "auth_secrets", "rollback_compat"]);
  if (cons.length) req.push("## Restricciones", "", ...cons, "");
  writeFileSync(`${dir}/requirements.md`, req.join("\n") + "\n");

  const des = [`# ${f.id} · ${f.title} — Diseño`, ""];
  if (f.scope?.length) des.push("## Scope (archivos que puede tocar)", "", ...f.scope.map((s) => `- \`${s}\``), "");
  const dd = dimList(intv, ["data_model", "external_contracts", "edge_cases", "ui_states"]);
  if (dd.length) des.push("## Enfoque", "", ...dd, "");
  if (intv?.answers && Object.keys(intv.answers).length) des.push("## Decisiones de la entrevista", "", ...Object.entries(intv.answers).map(([k, v]) => `- **${k}:** ${v}`), "");
  if (crit?.items?.length) des.push(`## Crítica adversarial (ronda ${crit.rounds})`, "", ...crit.items.map((i) => `- ${i}`), "");
  writeFileSync(`${dir}/design.md`, des.join("\n") + "\n");

  const tk = [`# ${f.id} · ${f.title} — Tareas`, ""];
  if (f.test_first) {
    tk.push("## Fase 1 · Tests de aceptación (rol `.harness/roles/test-author.md`)", "",
      "Tests escritos sin implementación, que FALLAN, etiquetados con su criterio. Cierra con `spec.mjs tests-ready`.", "");
    (f.acceptance ?? []).forEach((a, i) => tk.push(`- [ ] Test ${reqTag(f.id, i + 1)} — ${a}`));
    tk.push("", "## Fase 2 · Implementación (rol `.harness/roles/implementer.md`)", "", "Los tests de la fase 1 están congelados: no se modifican.", "");
  } else tk.push("Checklist de implementación. El agente marca [x] al completar; los gates verifican.", "");
  if (f.acceptance?.length) f.acceptance.forEach((a, i) => tk.push(`- [ ] (T${i + 1}) ${a}  ↔ R${i + 1}`));
  else tk.push(`- [ ] ${f.description ?? f.title}`);
  if (!f.test_first) tk.push("- [ ] Tests que cubran los criterios de aceptación");
  // Volver a aprobar no borra el trabajo hecho: una tarea con el mismo texto que ya estaba marcada sigue marcada.
  const done = new Set(existsSync(`${dir}/tasks.md`)
    ? readFileSync(`${dir}/tasks.md`, "utf8").split("\n").filter((l) => /^\s*[-*] \[x\]/i.test(l)).map((l) => l.replace(/^\s*[-*] \[x\]\s*/i, "").trim())
    : []);
  const kept = tk.map((l) => { const m = l.match(/^(\s*[-*]) \[ \]\s*(.*)$/); return m && done.has(m[2].trim()) ? `${m[1]} [x] ${m[2]}` : l; });
  writeFileSync(`${dir}/tasks.md`, kept.join("\n") + "\n");
  return dir;
}

function appendOnce(path, marker, lines) {
  mkdirSync("docs", { recursive: true });
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (current.includes(marker)) return;
  writeFileSync(path, `${current.trimEnd()}\n\n${lines.join("\n")}\n`);
}

// Cada aprobación alimenta docs/ con contexto durable.
function writeDocsFromSpec(f, intv, crit) {
  const marker = `<!-- harness:${f.id} -->`;
  const title = f.title ?? f.name ?? f.id;
  const scope = (f.scope ?? []).map((s) => `  - \`${s}\``);
  const approach = dimList(intv, ["data_model", "external_contracts", "edge_cases", "ui_states"]);
  appendOnce("docs/ARCHITECTURE.md", marker, [marker, `## ${f.id} · ${title}`, "", f.description ?? "", "", "### Scope aprobado", "",
    ...(scope.length ? scope : ["  - (sin scope declarado)"]), "", ...(approach.length ? ["### Contexto técnico", "", ...approach, ""] : [])]);
  const decisions = dimList(intv, ["auth_secrets", "rollback_compat", "tests"]);
  const assumptions = (crit?.assumptions ?? []).map((i) => `- ${i}`);
  appendOnce("docs/DECISIONS.md", marker, [marker, `## ${new Date().toISOString().slice(0, 10)} · ${f.id} aprobado`, "",
    `Contexto: se aprobó el spec \`${f.id}\` (${title}).`, "",
    ...(decisions.length ? ["Decisiones registradas:", "", ...decisions, ""] : ["Decisión: implementar según el spec aprobado.", ""]),
    ...(assumptions.length ? ["Suposiciones aceptadas:", "", ...assumptions, ""] : []),
    "Consecuencia: futuras features deben respetar este contrato salvo nuevo ADR."]);
}

// Plantilla de entrevista (sin IA). El agente la rellena con el dev y luego corre `answer`.
function interview(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.sdd === false) { console.log(`Feature ${id} es sdd:false → sin entrevista. Apruébala: spec.mjs approve ${id}`); return; }
  const path = interviewPath(f);
  if (existsSync(path)) { console.log(`La entrevista ya existe: ${path} (no se sobrescribe). Edítala y corre: spec.mjs answer ${id}`); return; }
  const dimensions = Object.fromEntries(DIMENSIONS.map((d) => [d, { addressed: false, question: DIM_PROMPTS[d] }]));
  writeInterview(f, renderInterview(f, { dimensions, scope: f.scope ?? [], acceptance: f.acceptance ?? [] }));
  console.log(`Plantilla creada en ${path}.`);
  console.log(`Rellénala con el dev (pregunta concreta y **R:** por dimensión; ✅ en las cubiertas; scope y acceptance testables).`);
  console.log(`Después: spec.mjs critique ${id} → crítica con contexto limpio (subagente sdd-spec-critic) → spec.mjs answer ${id}`);
}

// Valida la entrevista editada. Una dimensión cuenta como cubierta si está en ✅ o tiene respuesta **R:**.
function answer(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  refuseParked(f);
  if (f.spec_approved) {
    if (!["pending", "spec_ready", "blocked"].includes(f.status)) throw new Error(`Feature ${id} ya está en ${f.status}: su spec no se reabre. Revierte o crea una feature nueva.`);
    // Reabrir la entrevista retira la aprobación: el dev tiene que volver a aprobar lo que cambie.
    f.spec_approved = false; delete f.approved_by; delete f.approved_at; delete f.answers_hash; f.status = "pending";
    saveSpec(spec);
    console.log(`⚠️  Feature ${id} estaba aprobada: se retira la aprobación hasta que el dev vuelva a aprobar.`);
  }
  const prior = readInterview(f);
  if (!prior.md) throw new Error(`No existe ${interviewPath(f)}. Corre antes: spec.mjs interview ${id}`);
  const acceptance = parseNumberedSection(prior.md, "Acceptance propuesto");
  const scope = parseScopeSection(prior.md);
  const dimensions = {};
  for (const d of DIMENSIONS) {
    const cur = prior.dimensions[d] ?? {};
    dimensions[d] = { addressed: cur.addressed === true || Boolean(prior.answers[d]), notes: cur.notes && cur.notes !== "pendiente" ? cur.notes : "", question: prior.questions[d] ?? DIM_PROMPTS[d] };
  }
  writeInterview(f, renderInterview(f, { dimensions, scope, acceptance, adversarialRaw: prior.adversarial.raw ?? ADV_PLACEHOLDER }, prior.answers, prior.questions));
  const missing = DIMENSIONS.filter((d) => !dimensions[d].addressed);
  if (missing.length) {
    console.log(`Feature ${id} aún NO está lista — dimensiones sin cubrir:`);
    missing.forEach((d) => console.log(`  [${d}] ${dimensions[d].question}`));
    return;
  }
  if (!acceptance.length) throw new Error(`Falta "Acceptance propuesto" en ${interviewPath(f)}.`);
  if (!scope.length) throw new Error(`Falta "Scope propuesto" en ${interviewPath(f)}.`);
  if (spec.rules.adversarial_review) {
    const crit = validateCritique(f, acceptance);
    if (!crit.ok) {
      console.log(`Feature ${id}: dimensiones cubiertas, pero la crítica adversarial no está lista:`);
      crit.problems.forEach((p) => console.log(`  - ${p}`));
      if (crit.exists && !crit.stale) console.log(`Completa ${critiquePath(f)}: el crítico (contexto limpio) señala; el dev decide cada ❓. Aceptar una propuesta como "⚠️ [Rn] suposición: …" no cambia el acceptance ni obliga a otra ronda.`);
      else if (crit.stale && crit.rounds >= (spec.rules.max_critique_rounds ?? 2)) console.log(`Ya van ${crit.rounds} ronda(s). Si los cambios solo aplican lo decidido en la crítica, el dev la sella: node .harness/spec.mjs critique ${id} --sellar`);
      else console.log(`Corre: node .harness/spec.mjs critique ${id}  y lanza el subagente sdd-spec-critic (o una sesión nueva con .harness/roles/spec-critic.md). No la escribas tú: tú redactaste el acceptance.`);
      return;
    }
  }
  f.acceptance = acceptance; f.scope = scope; f.status = "spec_ready";
  saveSpec(spec);
  console.log(`Feature ${id} → spec_ready. El dev la aprueba con: spec.mjs approve ${id}`);
}

// Prepara la crítica adversarial del acceptance actual (archiva la ronda anterior si el acceptance cambió).
function critique(id, flags = []) {
  const spec = loadSpec();
  const f = feature(spec, id);
  refuseParked(f);
  if (f.sdd === false) { console.log(`Feature ${id} es sdd:false: sin crítica.`); return; }
  const prior = readInterview(f);
  if (!prior.md) throw new Error(`No existe ${interviewPath(f)}. Corre antes: spec.mjs interview ${id}`);
  const acceptance = parseNumberedSection(prior.md, "Acceptance propuesto");
  if (!acceptance.length) throw new Error(`Falta "Acceptance propuesto" en ${interviewPath(f)}: no hay nada que criticar.`);
  if (flags.includes("--sellar")) {
    const s = sealCritique(f, acceptance);
    if (!s.ok) throw new Error(`No se puede sellar:\n  - ${s.problems.join("\n  - ")}`);
    console.log(`Crítica sellada (ronda ${s.rounds})${s.stale ? ": el acceptance actual se da por revisado sin otra ronda" : ""}. Siguiente: spec.mjs answer ${id}`);
    return;
  }
  const max = spec.rules.max_critique_rounds ?? 2;
  const res = prepareCritique(f, acceptance, { maxRounds: max });
  if (res.refused) {
    console.log(`Ya hubo ${res.round} ronda(s) de crítica (máximo ${max}). No se lanza otra: un crítico nuevo siempre encuentra algo más fino.`);
    console.log("El dev decide lo que queda:");
    console.log(`  - Si los cambios del acceptance solo aplican lo decidido en la crítica: node .harness/spec.mjs critique ${id} --sellar`);
    console.log(`  - Si el spec ha cambiado de verdad (otra feature, otro alcance): sube rules.max_critique_rounds o divide la feature.`);
    process.exitCode = 1;
    return;
  }
  if (res.archived) console.log(`El acceptance cambió: la ronda anterior queda en ${res.archived}.`);
  console.log(res.created ? `Plantilla de crítica (ronda ${res.round} de ${max}) en ${res.path} (R1…R${acceptance.length}).` : `La crítica de este acceptance ya existe: ${res.path}.`);
  if (res.round > 1) console.log("Ronda de VERIFICACIÓN: el crítico solo comprueba las resoluciones de la ronda anterior, no busca huecos nuevos.");
  console.log("Lánzala con CONTEXTO LIMPIO, no la escribas tú:");
  console.log(`  - Claude Code: usa el subagente sdd-spec-critic con la feature ${id}.`);
  console.log("  - Otros agentes: sesión nueva con el prompt de .harness/roles/spec-critic.md.");
  console.log("Después el dev decide cada ❓: aceptar la propuesta como `⚠️ [Rn] suposición: …` NO cambia el acceptance y no obliga a otra ronda.");
}

// Una feature apartada o pospuesta no se toca con answer / force-ready: primero unshelve / unpostpone.
const PARKED = ["shelved", "postponed"];
const refuseParked = (f) => { if (PARKED.includes(f.status)) throw new Error(`Feature ${f.id} está ${f.status === "shelved" ? "apartada (shelved): reactívala con unshelve" : "pospuesta (postponed): reactívala con unpostpone"} antes de seguir con su entrevista.`); };

function forceReady(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  refuseParked(f);
  if (f.sdd === false) { console.log(`Feature ${id} es sdd:false; usa approve directo.`); return; }
  const prior = readInterview(f);
  const acceptance = parseNumberedSection(prior.md, "Acceptance propuesto");
  const scope = parseScopeSection(prior.md);
  if (!acceptance.length) throw new Error(`No hay "Acceptance propuesto" en ${interviewPath(f)}.`);
  if (!scope.length) throw new Error(`No hay "Scope propuesto" en ${interviewPath(f)}.`);
  Object.assign(f, { acceptance, scope, status: "spec_ready", manual_spec_ready: true, manual_spec_ready_at: new Date().toISOString(),
    manual_spec_ready_reason: "Dev override: marcada como suficientemente especificada pese a dimensiones o revisión adversarial pendientes." });
  saveSpec(spec);
  console.log(`Feature ${id} → spec_ready por override manual. Revisa y aprueba: spec.mjs approve ${id}`);
}

function approve(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  const by = process.env.USER || process.env.USERNAME || "dev";
  let intv = null, crit = null;
  if (f.sdd !== false) {
    if (f.status !== "spec_ready") throw new Error(`Feature ${id} debe estar en spec_ready (está en ${f.status}). Completa la entrevista.`);
    intv = readInterview(f);
    crit = validateCritique(f, f.acceptance);
    if (spec.rules.adversarial_review && !crit.ok && !f.manual_spec_ready) {
      throw new Error(`La crítica adversarial no es válida para el acceptance actual:\n  - ${crit.problems.join("\n  - ")}\nRepite: spec.mjs critique ${id} → crítico con contexto limpio → spec.mjs answer ${id}`);
    }
    f.answers_hash = answersHash(intv.answers);
    if (crit.exists) { f.critique_hash = acceptanceHash(f.acceptance); f.critique_rounds = crit.rounds; }
    // El dev es el último filtro: ve lo que aprueba.
    console.log(`Crítica adversarial: ${crit.exists ? `ronda ${crit.rounds}, ${crit.items.length} punto(s)` : "no hay"}${crit.sealed ? ` — sellada: ${crit.sealed}` : ""}${f.manual_spec_ready ? " (spec_ready por override manual)" : ""}.`);
    if (crit.assumptions.length) { console.log("Suposiciones que apruebas:"); crit.assumptions.forEach((a) => console.log(`  ${a}`)); }
  }
  f.test_first = f.sdd !== false && spec.rules.test_first === true;
  Object.assign(f, { spec_approved: true, approved_by: by, approved_at: new Date().toISOString() });
  saveSpec(spec);
  const dir = writeSpecFolder(f, intv, crit);
  writeDocsFromSpec(f, intv, crit);
  // La crítica se guarda en el spec durable (las entrevistas no se versionan).
  if (crit?.exists) writeFileSync(`${dir}/critique.md`, readFileSync(critiquePath(f), "utf8"));
  commit(["spec.json", dir, "docs"], `spec: approve #${f.id} ${f.name}`);
  console.log(`Feature ${id} aprobada por ${by}. Spec durable en ${dir}/ (requirements, design, tasks).`);
  console.log(`Para empezar: node .harness/spec.mjs start ${id}`);
}

// Empieza a trabajar en una feature aprobada: testing (test-first) o in_progress.
export function startFeature(spec, f, { goal = null, requireGoal = false } = {}) {
  if (f.spec_approved !== true) throw new Error(`Feature ${f.id} no está aprobada (el dev corre spec.mjs approve ${f.id}).`);
  if (PARKED.includes(f.status)) throw new Error(`Feature ${f.id} está ${f.status}.`);
  if (!["pending", "spec_ready", "blocked"].includes(f.status)) throw new Error(`Feature ${f.id} está en ${f.status}: no se puede empezar.`);
  const deps = pendingDeps(spec, f);
  if (deps.length) throw new Error(`Feature ${f.id} depende de ${deps.join(", ")}, que aún no están en done.`);
  const other = otherActive(spec, f);
  if (other) {
    const max = maxActive(spec), open = activeFeatures(spec, f).map((o) => `${o.id} (${o.status})`).join(", ");
    throw new Error(max === 1
      ? `Una feature a la vez: ${other.id} (${other.name}) está en ${other.status}. Ciérrala (done), apártala o revierte antes de empezar ${f.id}. Para trabajar en varias en paralelo, el dev sube el límite: node .harness/spec.mjs max-active <n>`
      : `Límite de ${max} features abiertas alcanzado: ${open}. Cierra una o el dev sube el límite: node .harness/spec.mjs max-active <n>`);
  }
  // En paralelo, cada fichero tiene que ser de una sola feature: si no, no se sabe a quién commitearlo.
  for (const o of activeFeatures(spec, f)) {
    const clash = scopesOverlap(f, o);
    if (clash) throw new Error(`El scope de ${f.id} se solapa con el de ${o.id} (${o.status}): ${clash}. En paralelo cada fichero es de una sola feature: espera a cerrar ${o.id} o el dev ajusta uno de los dos scopes con: node .harness/spec.mjs scope <id> <ruta|glob>…`);
  }
  if (requireGoal && spec.rules.restate_goal && f.sdd !== false) {
    const bad = !goal || (goal.objective ?? "").trim().length < 20 || (goal.doneWhen ?? "").trim().length < 15;
    if (bad) throw new Error([
      `Antes de empezar ${f.id}, repite el objetivo con tus palabras y di qué cuenta como hecho, con una prueba medible.`,
      "Un malentendido aquí cuesta un mensaje; descubierto al final, cuesta un día. Enséñaselo al dev y, si está de acuerdo:",
      `  node .harness/spec.mjs start ${f.id} --objetivo "<qué quiere el dev y qué problema resuelve>" --hecho-cuando "<prueba: p. ej. un chat de 2.000 mensajes abre en <100 ms, en vídeo, sin quitar tests>" --confirmado "<lo que dijo>"`,
    ].join("\n"));
    f.goal = goal.objective.trim(); f.done_when = goal.doneWhen.trim();
    const dir = `${SPECDIR}/${f.id}-${f.name}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/goal.md`, `# ${f.id} · ${f.title ?? f.name} — Objetivo\n\n## Con palabras del agente\n\n${f.goal}\n\n## Hecho cuando\n\n${f.done_when}\n`);
  }
  f.status = f.test_first ? "testing" : "in_progress";
  f.started_at = new Date().toISOString();
  try { f.start_commit = git(["rev-parse", "HEAD"]).trim(); } catch { /* repo sin commits */ }
}

const flag = (rest, name) => { const i = rest.indexOf(name); return i === -1 ? null : (rest[i + 1] ?? ""); };

function start(id, rest = []) {
  const spec = loadSpec();
  const f = feature(spec, id);
  startFeature(spec, f, { requireGoal: true, goal: { objective: flag(rest, "--objetivo"), doneWhen: flag(rest, "--hecho-cuando") } });
  saveSpec(spec);
  if (f.status === "testing") {
    console.log(`Feature ${id} → testing. Fase 1: tests de aceptación con contexto limpio (rol .harness/roles/test-author.md).`);
    console.log(`  Un test por criterio como mínimo, etiquetado ${reqTag(f.id, 1)} … ${reqTag(f.id, f.acceptance?.length ?? 1)}. Sin tocar código de producción.`);
    console.log(`  Cierra con: node .harness/spec.mjs tests-ready ${id}`);
  } else console.log(`Feature ${id} → in_progress. Implementa y cierra con: node .harness/orchestrator.mjs --verify ${id}`);
}

function testsReadyCmd(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status !== "testing") throw new Error(`Feature ${id} no está en testing (está en ${f.status}).`);
  const res = checkTestsReady(spec, f);
  if (!res.ok) { console.error(`Feature ${id} sigue en testing:`); res.problems.forEach((p) => console.error(`  - ${p}`)); process.exit(1); }
  saveSpec(spec);
  console.log(`Feature ${id} → in_progress. Tests congelados (${res.files.length}): ${res.files.join(", ")}`);
  if (!res.red.scoped) console.log('  ⚠️  Sin comando de tests por fichero: el rojo se comprobó con la suite entera (más débil). El dev lo configura con: spec.mjs test-cmd "<glob>" "<comando con {files}>"');
  console.log(`  Fase 2: implementa (rol .harness/roles/implementer.md) sin tocar esos tests y cierra con: node .harness/orchestrator.mjs --verify ${id}`);
}

// (dev) Fixtures o datos que el autor de tests puede escribir en la fase testing. No cuentan como tests.
function testSupport(id, paths) {
  if (!paths.length) throw new Error("Uso: spec.mjs test-support <id> <ruta>… (admite globs)");
  const spec = loadSpec();
  const f = feature(spec, id);
  f.test_support = [...new Set([...(f.test_support ?? []), ...paths])];
  saveSpec(spec);
  commit(["spec.json"], `chore: #${f.id} test_support`);
  console.log(`Feature ${id}: test_support = ${f.test_support.join(", ")}`);
}
// (dev) Patrones extra que cuentan como test en todo el repo.
function testPatterns(patterns) {
  const spec = loadSpec();
  spec.rules.test_patterns = [...new Set([...spec.rules.test_patterns, ...patterns])];
  saveSpec(spec);
  commit(["spec.json"], "chore: test_patterns");
  console.log(`test_patterns = ${spec.rules.test_patterns.join(", ")}`);
}

// (dev) Comando que ejecuta un tipo de fichero de test (repos con varios lenguajes). Lo usan el rojo de tests-ready y el gate acceptance.
function testCmd(glob, cmd) {
  if (!glob || !cmd || !cmd.includes("{files}")) throw new Error('Uso: spec.mjs test-cmd "<glob>" "<comando con {files}>"   p. ej. test-cmd "**/*.py" "uv run python -m pytest {files}"   ("*" = para todos)');
  const p = new URL("./gates.config.json", import.meta.url);
  const cfg = JSON.parse(readFileSync(p, "utf8"));
  if (glob === "*") cfg.testFileCmd = cmd;
  else { cfg.testFileCmds ??= {}; cfg.testFileCmds[glob] = cmd; }
  writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
  commit([".harness/gates.config.json"], `chore: comando de tests para ${glob}`);
  console.log(glob === "*" ? `testFileCmd = ${cmd}` : `testFileCmds["${glob}"] = ${cmd}`);
}

// (dev) Ajusta el scope de una feature sin reabrir su entrevista ni su aprobación (p. ej. quitar un comodín de sobra
// para que otra feature pueda abrirse en paralelo). Queda registrado en spec/<id>-<name>/design.md.
function setScope(id, entries) {
  if (!entries.length) throw new Error('Uso: spec.mjs scope <id> <ruta|glob>…   (sustituye el scope entero; p. ej. scope 355 "apps/web/**" "docs/egress.md")');
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status === "done") throw new Error(`Feature ${id} está en done: su scope ya no cambia.`);
  const before = f.scope ?? [];
  f.scope = [...new Set(entries)];
  for (const o of activeFeatures(spec, f)) {
    const clash = scopesOverlap(f, o);
    if (clash) throw new Error(`El scope nuevo se solaparía con ${o.id} (${o.status}): ${clash}. No se ha cambiado nada.`);
  }
  const files = [];
  if (["testing", "in_progress"].includes(f.status)) {
    const outside = changedFiles().filter((p) => matchesAny(p, before) && !matchesAny(p, f.scope));
    if (outside.length) console.log(`⚠️  Cambios sin commitear que quedan fuera del scope nuevo (diff-scope los marcará): ${outside.join(", ")}`);
  }
  const design = `${SPECDIR}/${f.id}-${f.name}/design.md`;
  if (existsSync(design)) {
    writeFileSync(design, `${readFileSync(design, "utf8").trimEnd()}\n\n## Scope ajustado (${new Date().toISOString().slice(0, 10)}, ${process.env.USER || process.env.USERNAME || "dev"})\n\n- antes: ${before.map((s) => `\`${s}\``).join(", ") || "(vacío)"}\n- ahora: ${f.scope.map((s) => `\`${s}\``).join(", ")}\n`);
    files.push(design);
  }
  saveSpec(spec);
  commit(["spec.json", ...files], `spec: scope de #${f.id} ${f.name}`);
  console.log(`Feature ${id}: scope = ${f.scope.join(", ")} (la aprobación se mantiene).`);
}

/**
 * Lecciones: cada corrección del dev se convierte en un check, para que el siguiente agente no pueda repetirla.
 *   leccion "<lo que corregiste>"          → abre L<n> en docs/LESSONS.md
 *   leccion L<n> --check "<qué lo impide>"  → la cierra con el check (mejor diseño > lint/test/guard > regla escrita)
 */
const LESSONS = "docs/LESSONS.md";
export function readLessons() {
  if (!existsSync(LESSONS)) return [];
  return [...readFileSync(LESSONS, "utf8").matchAll(/^## (L\d+) · ([^·\n]+) · (abierta|cerrada)\s*$([\s\S]*?)(?=^## L\d+ · |(?![\s\S]))/gm)]
    .map((m) => ({ id: m[1], date: m[2].trim(), status: m[3], body: m[4].trim() }));
}
function lesson(first, rest) {
  mkdirSync("docs", { recursive: true });
  let md = existsSync(LESSONS) ? readFileSync(LESSONS, "utf8") : LESSONS_HEAD;
  if (/^L\d+$/.test(first ?? "")) {
    const check = flag(rest, "--check");
    if (!check || check.trim().length < 10) throw new Error('Uso: spec.mjs leccion L<n> --check "<qué lo impide ahora: regla de lint, test, regla del guard, cambio de diseño…>"');
    const re = new RegExp(`^## ${first} · ([^·\\n]+) · abierta[ \\t]*$`, "m");
    if (!re.test(md)) throw new Error(`No hay una lección abierta ${first} en ${LESSONS}.`);
    md = md.replace(re, `## ${first} · $1 · cerrada`).replace(new RegExp(`(## ${first} · [^\\n]+\\n[\\s\\S]*?)Check: \\(pendiente\\)`), `$1Check: ${check.trim()}`);
    writeFileSync(LESSONS, md);
    commit([LESSONS], `docs: lección ${first} cerrada`);
    console.log(`${first} cerrada: ${check.trim()}`);
    return;
  }
  const text = [first, ...rest].join(" ").trim();
  if (text.length < 10) throw new Error('Uso: spec.mjs leccion "<la corrección del dev, en una frase>"');
  const n = readLessons().length + 1;
  md = `${md.trimEnd()}\n\n## L${n} · ${new Date().toISOString().slice(0, 10)} · abierta\n\nCorrección: ${text}\nCheck: (pendiente)\n`;
  writeFileSync(LESSONS, md);
  commit([LESSONS], `docs: lección L${n}`);
  console.log(`L${n} abierta. Ahora haz que ese error sea imposible, por este orden:`);
  console.log("  1. cambia el código o el diseño para que no pueda pasar   2. regla de lint, test o regla del guard");
  console.log("  3. regla escrita (docs/CONVENTIONS.md o un skill)         4. confiar en que alguien lo vea: no vale");
  console.log(`Cuando exista el check: node .harness/spec.mjs leccion L${n} --check "<qué lo impide ahora>"`);
}
const LESSONS_HEAD = "# Lecciones\n\n> Cada corrección del dev se convierte en un check, para que el siguiente agente no pueda repetirla.\n> Orden: cambiar el diseño > lint, test o regla del guard > regla escrita. Una lección abierta es un error que todavía se puede repetir.\n";

// (dev) Cambia una regla de spec.json (solo claves conocidas).
function setRule(key, value) {
  const spec = loadSpec();
  if (!(key in spec.rules)) throw new Error(`Regla desconocida: ${key}. Conocidas: ${Object.keys(spec.rules).join(", ")}`);
  let v = value;
  try { v = JSON.parse(value); } catch { /* texto */ }
  spec.rules[key] = v;
  saveSpec(spec);
  commit(["spec.json"], `chore: rules.${key} = ${JSON.stringify(v)}`);
  console.log(`rules.${key} = ${JSON.stringify(v)}`);
}

// Prueba de uso real: progress/proof_<name>.md con una línea "- R<n>: <artefacto o 'cubierto por …'>" por criterio.
export function validateProof(f) {
  const path = `progress/proof_${f.name}.md`;
  if (!existsSync(path)) return [`Falta ${path}: la prueba de que funciona usando la app (rol sdd-verifier), con una línea "- R<n>: <ruta del artefacto>" por criterio.`];
  const lines = readFileSync(path, "utf8").split("\n");
  const problems = [];
  (f.acceptance ?? []).forEach((_, i) => {
    const line = lines.find((l) => new RegExp(`^\\s*[-*]\\s*R${i + 1}\\s*:`).test(l));
    if (!line) { problems.push(`R${i + 1} sin prueba en ${path}.`); return; }
    if (/cubierto por/i.test(line)) return;
    const paths = line.replace(/^[^:]*:/, "").split(/[\s`()\[\],]+/).filter((tok) => /[./]/.test(tok) && !/^https?:/.test(tok));
    if (!paths.some((p) => existsSync(p))) problems.push(`R${i + 1}: ningún artefacto de la línea existe en esta máquina (${line.trim()}).`);
  });
  return problems;
}

// (dev) Cuántas features puede haber abiertas a la vez (testing, in_progress, review_pending).
function setMaxActive(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1) throw new Error("Uso: spec.mjs max-active <n>   (n ≥ 1; 1 = una feature a la vez)");
  const spec = loadSpec();
  spec.rules.max_active_features = v;
  spec.rules.one_feature_at_a_time = v === 1;
  saveSpec(spec);
  commit(["spec.json"], `chore: max_active_features = ${v}`);
  console.log(`Features abiertas a la vez: como mucho ${v}.${v > 1 ? " Cada una con un scope que no se solape con las demás; cada --verify commitea solo lo suyo." : ""}`);
}

/**
 * (dev) Enmienda de tests congelados: para cuando un test de aceptación está mal (no compila, asume algo que el
 * spec no dice) y la implementación ya existe, así que repetir la fase de tests no tiene sentido (no habría rojo).
 *   amend-tests <id> "motivo"   → el hook deja editar los tests congelados de la feature; --verify no pasa.
 *   amend-tests <id> --cerrar   → vuelve a congelar y deja el diff y el motivo en progress/test-amendments_<name>.md
 *                                  para la revisión del diff (que comprueba que la enmienda arregla y no ablanda).
 */
function amendTests(id, rest) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status !== "in_progress" || !f.frozen_tests) throw new Error(`Feature ${id} no está en in_progress con tests congelados (está en ${f.status}).`);
  if (!rest.includes("--cerrar")) {
    const reason = rest.join(" ").trim();
    if (f.test_amend) throw new Error(`Ya hay una enmienda abierta (${f.test_amend.reason}). Ciérrala con: spec.mjs amend-tests ${id} --cerrar`);
    if (reason.length < 10) throw new Error('Indica el motivo (mínimo 10 caracteres): spec.mjs amend-tests <id> "qué está mal en el test"');
    if (!frozenContents(f)) throw new Error("No hay copia de los tests congelados en esta máquina: no se podría dejar el diff de la enmienda.");
    f.test_amend = { reason, opened_at: new Date().toISOString(), by: process.env.USER || process.env.USERNAME || "dev" };
    saveSpec(spec);
    commit(["spec.json"], `chore: #${f.id} enmienda de tests abierta`);
    console.log(`Enmienda abierta en ${id}: ya se pueden editar ${Object.keys(f.frozen_tests).join(", ")}.`);
    console.log("Corrige SOLO lo que dice el motivo: arreglar el test, no ablandar lo que comprueba. --verify no pasa hasta cerrarla.");
    console.log(`Al terminar, ciérrala con: node .harness/spec.mjs amend-tests ${id} --cerrar`);
    return;
  }
  if (!f.test_amend) throw new Error(`Feature ${id} no tiene una enmienda de tests abierta.`);
  const files = Object.keys(f.frozen_tests);
  const missing = untracedRequirements(f, files.filter((p) => existsSync(p)));
  if (missing.length) throw new Error(`Tras la enmienda faltan tests para: ${missing.map((n) => `R${n}`).join(", ")}. Un criterio no puede quedarse sin test.`);
  const before = frozenContents(f) ?? {};
  const changed = files.filter((p) => !existsSync(p) || readFileSync(p, "utf8") !== before[p]);
  const diffs = changed.map((p) => {
    const a = (before[p] ?? "").split("\n"), b = (existsSync(p) ? readFileSync(p, "utf8") : "").split("\n");
    return [`### ${p}`, "", "```diff", ...lineDiff(a, b), "```", ""].join("\n");
  });
  const log = `progress/test-amendments_${f.name}.md`;
  mkdirSync("progress", { recursive: true });
  const head = existsSync(log) ? readFileSync(log, "utf8") : `# Enmiendas de tests congelados · ${f.id} · ${f.title ?? f.name}\n\n> La revisión del diff comprueba que cada enmienda arregla el test sin ablandar lo que comprueba.\n`;
  writeFileSync(log, `${head.trimEnd()}\n\n## ${new Date().toISOString().slice(0, 10)} · ${f.test_amend.by}\n\nMotivo: ${f.test_amend.reason}\n\n${changed.length ? diffs.join("\n") : "(sin cambios en los tests)\n"}`);
  f.frozen_tests = Object.fromEntries(files.filter((p) => existsSync(p)).map((p) => [p, fileHash(p)]));
  snapshot(f, Object.keys(f.frozen_tests));
  f.test_amendments = (f.test_amendments ?? 0) + 1;
  delete f.test_amend;
  saveSpec(spec);
  commit(["spec.json", log], `chore: #${f.id} enmienda de tests cerrada`);
  console.log(`Tests de ${id} congelados de nuevo (${changed.length} cambiado(s)). Enmienda registrada en ${log}.`);
}

// Diff mínimo por líneas (LCS) para dejar la enmienda legible sin depender de git.
function lineDiff(a, b) {
  const n = a.length, m = b.length, dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (dp[i + 1][j] >= dp[i][j + 1]) out.push(`- ${a[i++]}`); else out.push(`+ ${b[j++]}`);
  }
  while (i < n) out.push(`- ${a[i++]}`);
  while (j < m) out.push(`+ ${b[j++]}`);
  return out;
}

function restoreTests(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  const restored = restoreFrozen(f);
  console.log(restored.length ? `Restaurados: ${restored.join(", ")}` : `Feature ${id} no tiene tests congelados.`);
}

function done(id, flags) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status !== "review_pending") throw new Error(`Feature ${id} no está en review_pending (está en ${f.status}).`);
  const reviewPath = `progress/diffreview_${f.name}.md`;
  if (spec.rules.diff_review && f.sdd !== false && !flags.includes("--sin-revision")) {
    const txt = existsSync(reviewPath) ? readFileSync(reviewPath, "utf8") : "";
    const verdict = txt.match(/Veredicto:\s*\**\s*(APROBADO|CAMBIOS)/i)?.[1]?.toUpperCase();
    if (!verdict) throw new Error(`Falta la revisión del diff en ${reviewPath} (rol .harness/roles/diff-reviewer.md, con una línea "Veredicto: APROBADO" o "Veredicto: CAMBIOS"). Para saltarla: spec.mjs done ${id} --sin-revision`);
    if (verdict === "CAMBIOS") throw new Error(`La revisión del diff pide cambios (${reviewPath}). Corrige, vuelve a pasar --verify y repite la revisión.`);
  }
  if (spec.rules.break_review && f.sdd !== false && !flags.includes("--sin-romper")) {
    const br = `progress/breakreview_${f.name}.md`;
    const txt = existsSync(br) ? readFileSync(br, "utf8") : "";
    const verdict = txt.match(/Veredicto:\s*\**\s*(APROBADO|CAMBIOS)/i)?.[1]?.toUpperCase();
    if (!verdict) throw new Error(`Falta el intento de romperlo en ${br} (subagentes sdd-breaker, varios ángulos, con "Veredicto: APROBADO" o "Veredicto: CAMBIOS"). Para saltarlo, decisión del dev: --sin-romper`);
    if (verdict === "CAMBIOS") throw new Error(`Han roto la feature (${br}): vuelve a implementar con la prueba del fallo, --verify y repite.`);
  }
  if (spec.rules.require_proof && f.sdd !== false && !flags.includes("--sin-prueba")) {
    const problems = validateProof(f);
    if (problems.length) throw new Error(`Falta la prueba de que funciona:\n  - ${problems.join("\n  - ")}\nPara saltarla, decisión del dev: --sin-prueba`);
  }
  const open = readLessons().filter((l) => l.status === "abierta");
  if (open.length) console.log(`⚠️  Lecciones abiertas (errores que aún se pueden repetir): ${open.map((l) => l.id).join(", ")} — docs/LESSONS.md`);
  if (f.test_amendments) console.log(`Enmiendas de tests congelados en esta feature: ${f.test_amendments} (detalle en progress/test-amendments_${f.name}.md).`);
  f.status = "done"; f.done_at = new Date().toISOString();
  saveSpec(spec);
  clearFrozen(f);
  commit(["spec.json", reviewPath], `chore: #${f.id} ${f.name} → done`);
  console.log(`Feature ${id} → done.`);
}

// Apartar (decisión del dev): sale de la cola, conserva su spec, se puede reactivar.
const SHELVABLE = ["pending", "spec_ready", "blocked", "testing"];
function shelve(id, reason) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status === "shelved") throw new Error(`Feature ${id} ya está apartada.`);
  if (!SHELVABLE.includes(f.status)) throw new Error(`Feature ${id} está en ${f.status}: solo se pueden apartar ${SHELVABLE.join(", ")}. Una feature implementada se cierra con done o se revierte con git revert.`);
  const why = String(reason ?? "").trim();
  if (why.length < 10) throw new Error('Indica el motivo (mínimo 10 caracteres): node .harness/spec.mjs shelve <id> "motivo".');
  const dependents = spec.features.filter((x) => !["done", "shelved", "postponed"].includes(x.status) && (x.dependencies ?? []).map(String).includes(String(f.id)));
  Object.assign(f, { shelved_from: f.status, status: "shelved", shelved_at: new Date().toISOString().slice(0, 10), shelved_reason: why });
  saveSpec(spec);
  commit(["spec.json"], `chore: #${f.id} ${f.name} → shelved`);
  console.log(`Feature ${id} → shelved (estaba en ${f.shelved_from}). Reactivar: spec.mjs unshelve ${id}`);
  if (dependents.length) console.log(`⚠️  Dependen de ella: ${dependents.map((x) => x.id).join(", ")}. No podrán empezar mientras no esté done.`);
}
function unshelve(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status !== "shelved") throw new Error(`Feature ${id} no está apartada (está en ${f.status}).`);
  f.status = f.shelved_from === "pending" ? "pending" : "spec_ready";
  delete f.shelved_from; delete f.shelved_at; delete f.shelved_reason;
  saveSpec(spec);
  commit(["spec.json"], `chore: #${f.id} ${f.name} → ${f.status} (reactivada)`);
  console.log(`Feature ${id} reactivada → ${f.status}.`);
}

// Posponer: el spec es bueno pero hoy no hace falta; espera un DISPARADOR observable.
const POSTPONABLE = ["pending", "spec_ready", "blocked", "testing"];
function postpone(id, trigger) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status === "postponed") throw new Error(`Feature ${id} ya está pospuesta.`);
  if (f.status === "shelved") throw new Error(`Feature ${id} está apartada (shelved): reactívala con unshelve antes de posponerla.`);
  if (!POSTPONABLE.includes(f.status)) throw new Error(`Feature ${id} está en ${f.status}: solo se pueden posponer ${POSTPONABLE.join(", ")}.`);
  const when = String(trigger ?? "").trim();
  if (when.length < 10) throw new Error('Indica el disparador, lo observable que dirá «ahora sí» (mínimo 10 caracteres): node .harness/spec.mjs postpone <id> "cuando …".');
  const dependents = spec.features.filter((x) => !["done", "shelved", "postponed"].includes(x.status) && (x.dependencies ?? []).map(String).includes(String(f.id)));
  Object.assign(f, { postponed_from: f.status, status: "postponed", postponed_at: new Date().toISOString().slice(0, 10), postponed_trigger: when });
  saveSpec(spec);
  commit(["spec.json"], `chore: #${f.id} ${f.name} → postponed`);
  console.log(`Feature ${id} → postponed (estaba en ${f.postponed_from}). Disparador: ${when}`);
  if (dependents.length) console.log(`⚠️  Dependen de ella: ${dependents.map((x) => x.id).join(", ")}. No podrán empezar mientras esté pospuesta.`);
}
function unpostpone(id) {
  const spec = loadSpec();
  const f = feature(spec, id);
  if (f.status !== "postponed") throw new Error(`Feature ${id} no está pospuesta (está en ${f.status}).`);
  f.status = f.postponed_from === "pending" ? "pending" : "spec_ready";
  delete f.postponed_from; delete f.postponed_at; delete f.postponed_trigger;
  saveSpec(spec);
  commit(["spec.json"], `chore: #${f.id} ${f.name} → ${f.status} (reactivada)`);
  console.log(`Feature ${id} reactivada → ${f.status}.`);
}

const USAGE = '(cualquier comando admite --confirmado "<lo que dijo el dev>")  Uso: node .harness/spec.mjs <interview|critique|answer|force-ready|approve|start|tests-ready|restore-tests|done|unshelve|unpostpone> <id>  |  critique <id> [--sellar]  |  test-support <id> <ruta>…  |  test-patterns <patrón>…  |  test-cmd "<glob>" "<cmd {files}>"  |  max-active <n>  |  start <id> --objetivo "…" --hecho-cuando "…"  |  leccion "…" | leccion L<n> --check "…"  |  rule <clave> <valor>  |  amend-tests <id> "motivo"|--cerrar  |  scope <id> <ruta|glob>…  |  done <id> [--sin-revision]  |  shelve <id> "motivo"  |  postpone <id> "disparador"';
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
// Decisiones del dev que puede ejecutar el agente tras preguntar y recibir un sí explícito: el agente pasa
// --confirmado "<lo que dijo el dev>" y queda registrado en progress/dev-confirmations.md. Así el dev decide
// sin teclear comandos y queda constancia de qué aprobó.
function extractConfirmation(argv) {
  const at = argv.indexOf("--confirmado");
  if (at === -1) return { argv, confirmation: null };
  const confirmation = String(argv[at + 1] ?? "").trim();
  if (!confirmation) throw new Error('--confirmado necesita lo que dijo el dev, p. ej. --confirmado "sí, apruébala"');
  return { argv: [...argv.slice(0, at), ...argv.slice(at + 2)], confirmation };
}
function logConfirmation(cmd, id, rest, confirmation) {
  const path = "progress/dev-confirmations.md";
  mkdirSync("progress", { recursive: true });
  const head = existsSync(path) ? readFileSync(path, "utf8").trimEnd() : "# Decisiones del dev ejecutadas por el agente\n\n> El agente preguntó, el dev contestó y el agente ejecutó el comando. Una línea por decisión.";
  const line = `- ${new Date().toISOString().slice(0, 16).replace("T", " ")} · \`spec.mjs ${[cmd, id, ...rest].join(" ")}\` · dev: «${confirmation.replace(/\s+/g, " ")}»`;
  writeFileSync(path, `${head}\n${line}\n`);
  commit([path], `chore: decisión del dev (${cmd} ${id})`);
}

if (isMain) {
  let parsed;
  try { parsed = extractConfirmation(process.argv.slice(2)); } catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
  const [cmd, id, ...rest] = parsed.argv;
  const cmds = { interview, critique: (x) => critique(x, rest), "test-support": (x) => testSupport(x, rest), "test-patterns": (x) => testPatterns([x, ...rest]), "test-cmd": (x) => testCmd(x, rest.join(" ")), "max-active": setMaxActive, leccion: (x) => lesson(x, rest), rule: (x) => setRule(x, rest.join(" ")), start: (x) => start(x, rest), "amend-tests": (x) => amendTests(x, rest), scope: (x) => setScope(x, rest), answer, "force-ready": forceReady, approve, "tests-ready": testsReadyCmd, "restore-tests": restoreTests,
    done: (x) => done(x, rest), shelve: (x) => shelve(x, rest.join(" ")), unshelve, postpone: (x) => postpone(x, rest.join(" ")), unpostpone };
  if (!cmds[cmd] || !id) { console.log(USAGE); process.exit(1); }
  try { cmds[cmd](id); } catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
  if (parsed.confirmation) logConfirmation(cmd, id, rest, parsed.confirmation);
}
