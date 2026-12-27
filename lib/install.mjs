// Instalación y actualización del harness en un repo. Idempotente y no destructiva:
// reescribe el código del harness (.harness/*.mjs, hooks, roles) y HARNESS.md, y nunca pisa
// la memoria (docs/, spec/, progress/), spec.json ni los gates ya configurados (solo los migra).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, statSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DEFAULT_RULES, STATUSES } from "../harness/common.mjs";
import { detectGates } from "./detect.mjs";

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8")).version;
export const INSTALL_CMD = "npx -y github:madgIitch/SDDHarness";

const GITIGNORE = [".harness/harness-state.json", ".harness/interviews/", ".harness/logs/", ".harness/frozen/", ".harness/proof/"];
const HOOK_CMD = "node .harness/hooks/guard.mjs";
const LEGACY_INIT_MARK = "init.sh — Bootstrap del SDD Harness";
const POINTER = `# Instrucciones del repo

Antes de actuar, lee \`HARNESS.md\` y síguelo.
Si falta el directorio \`.harness/\`, instálalo con \`${INSTALL_CMD} init\`.
Lee \`docs/\` para el contexto del proyecto antes de implementar.
Nunca implementes una feature cuyo spec no esté aprobado (\`spec_approved: true\`).
`;

export function install(root, { log = (m) => console.log(`  ${m}`), createRepo = false } = {}) {
  const at = (p) => join(root, p);
  const git = (args) => execFileSync("git", args, { cwd: root, stdio: "pipe", encoding: "utf8" });
  try { git(["rev-parse", "--is-inside-work-tree"]); }
  catch {
    if (!createRepo) throw new Error(`Esto no es un repo git. Para empezar uno nuevo: ${INSTALL_CMD} init`);
    git(["init", "-q"]);
    log("repo git creado (git init)");
  }
  const legacy = existsSync(at(".harness")) && !existsSync(at(".harness/VERSION"));
  const notes = [];
  // Ficheros que este upgrade escribe: el commit del upgrade lleva estos y nada más (no el trabajo en curso).
  const touched = new Set();
  const touch = (...ps) => ps.forEach((p) => touched.add(p));

  // 1. Código del harness: siempre la versión del paquete. Si alguien cambió a mano un fichero instalado
  //    (comparando con el manifiesto de la instalación anterior), se guarda una copia antes de sustituirlo.
  const backups = backupLocalChanges(root);
  if (backups.length) {
    log(`cambios locales en el harness guardados en .harness/local-changes/: ${backups.join(", ")}`);
    notes.push(`Había cambios a mano en ${backups.join(", ")}; están en .harness/local-changes/. Si eran un gate propio, pásalo a un "cmd" en gates.config.json (p. ej. "node scripts/mi-gate.mjs"): los scripts del harness se regeneran en cada upgrade.`);
  }
  copyTree(join(PKG_ROOT, "harness"), at(".harness"));
  writeFileSync(at(".harness/VERSION"), VERSION + "\n");
  const man = manifest(join(PKG_ROOT, "harness"));
  writeJson(at(".harness/MANIFEST.json"), man);
  touch(...Object.keys(man).map((r) => `.harness/${r}`), ".harness/VERSION", ".harness/MANIFEST.json", ...backups.map((r) => `.harness/local-changes/${r}`));
  log(`.harness/ → v${VERSION}${legacy ? " (migrado desde la versión bash)" : ""}`);

  // 2. Gates: detecta si no hay; si hay, migra lo roto sin tocar lo personalizado.
  const gatesPath = at(".harness/gates.config.json");
  const detected = detectGates(root);
  if (!existsSync(gatesPath)) {
    writeJson(gatesPath, detected.config); touch(".harness/gates.config.json");
    log(`gates.config.json creado (stack: ${detected.stack})`);
    if (detected.stack === "desconocido") notes.push("Stack no detectado: edita .harness/gates.config.json a mano.");
  } else {
    const cfg = JSON.parse(readFileSync(gatesPath, "utf8"));
    const changes = migrateGates(cfg, detected.config);
    if (changes.length) { writeJson(gatesPath, cfg); touch(".harness/gates.config.json"); changes.forEach((c) => log(`gates: ${c}`)); }
  }
  const gatesCfg = JSON.parse(readFileSync(gatesPath, "utf8"));
  const unknown = (gatesCfg.gates ?? []).filter((g) => !g.cmd && !BUILTIN_GATES.includes(g.name)).map((g) => g.name);
  if (unknown.length) notes.push(`Gates sin "cmd" que no son integrados: ${unknown.join(", ")}. Fallarán en --verify: ponles un comando o quítalos de .harness/gates.config.json.`);
  if (!gatesCfg.testFileCmd && !Object.keys(gatesCfg.testFileCmds ?? {}).length) notes.push('Sin comando de tests por fichero: el rojo de test-first usará la suite entera. Configúralo con: node .harness/spec.mjs test-cmd "<glob>" "<comando con {files}>" (uno por lenguaje si hay varios; "*" para todos).');

  // 3. spec.json: crea o completa reglas que falten.
  const specPath = at("spec.json");
  if (!existsSync(specPath)) {
    // Repo nuevo: la fábrica completa desde el principio (prueba de uso real y enjambre que intenta romperlo).
    writeJson(specPath, { project: "REPLACE_ME", description: "", rules: { ...DEFAULT_RULES, require_proof: true, break_review: true, valid_status: STATUSES }, features: [] }); touch("spec.json");
    log("spec.json creado");
  } else {
    const spec = JSON.parse(readFileSync(specPath, "utf8"));
    spec.rules ??= {};
    const added = Object.keys(DEFAULT_RULES).filter((k) => !(k in spec.rules));
    for (const k of added) spec.rules[k] = DEFAULT_RULES[k];
    const statusChanged = JSON.stringify(spec.rules.valid_status) !== JSON.stringify(STATUSES);
    spec.rules.valid_status = STATUSES;
    if (added.length || statusChanged) { writeJson(specPath, spec); touch("spec.json"); log(`spec.json: reglas nuevas ${added.length ? added.join(", ") : "(ninguna)"}; valid_status actualizado`); }
    if (added.includes("require_proof")) notes.push("Nuevo: prueba de uso real (rol sdd-verifier) y enjambre que intenta romperlo (sdd-breaker). Están desactivados en este repo. Primero rellena docs/FEATURE_MAP.md y la sección «Verificación» de docs/CONVENTIONS.md con la herramienta que usa la app; después: node .harness/spec.mjs rule require_proof true  y  rule break_review true");
    const legacyApproved = spec.features.filter((f) => f.spec_approved && f.test_first === undefined && ["pending", "spec_ready"].includes(f.status));
    if (legacyApproved.length) notes.push(`Features aprobadas antes de test-first (${legacyApproved.map((f) => f.id).join(", ")}): siguen el flujo antiguo, sin fase de tests: 'node .harness/spec.mjs start <id>' → implementar → '--verify'. Las nuevas aprobaciones ya serán test-first.`);
  }

  // 4. HARNESS.md gestionado. Uno antiguo sin marca se guarda en docs/ y su sección de ramas pasa a CONVENTIONS.
  mkdirSync(at("docs"), { recursive: true });
  const harnessPath = at("HARNESS.md");
  if (existsSync(harnessPath) && !readFileSync(harnessPath, "utf8").includes("sddharness:managed")) {
    const old = readFileSync(harnessPath, "utf8");
    renameSync(harnessPath, at("docs/HARNESS.legacy.md")); touch("docs/HARNESS.legacy.md");
    log("HARNESS.md antiguo → docs/HARNESS.legacy.md");
    const ramas = old.split("\n## Ramas")[1]?.split("\n## ")[0]?.trim();
    if (ramas) {
      touch("docs/CONVENTIONS.md");
      appendOnce(at("docs/CONVENTIONS.md"), "<!-- sddharness:ramas -->", ["<!-- sddharness:ramas -->", "## Ramas (migrado del HARNESS.md antiguo)", "", ramas]);
      log("sección de ramas del HARNESS.md antiguo → docs/CONVENTIONS.md");
    }
    notes.push("Revisa docs/HARNESS.legacy.md: si tenía reglas propias del repo, muévelas a docs/CONVENTIONS.md y borra el legacy.");
  }
  writeFileSync(harnessPath, renderHarness(gatesCfg, readSpecRules(specPath))); touch("HARNESS.md");
  log("HARNESS.md regenerado");

  // 5. Memoria (solo si falta).
  for (const [p, body] of Object.entries(SEEDS)) if (!existsSync(at(p))) { mkdirSync(dirname(at(p)), { recursive: true }); writeFileSync(at(p), body); touch(p); log(`creado ${p}`); }

  // 6. Punteros CLAUDE.md / AGENTS.md.
  for (const f of ["CLAUDE.md", "AGENTS.md"]) {
    const p = at(f);
    if (!existsSync(p)) { writeFileSync(p, POINTER); touch(f); log(`creado ${f}`); continue; }
    let txt = readFileSync(p, "utf8");
    const before = txt;
    txt = txt.replace(/Si falta el directorio `\.harness\/`, instálalo con `bash init\.sh`\./g, `Si falta el directorio \`.harness/\`, instálalo con \`${INSTALL_CMD} init\`.`);
    if (!txt.includes("HARNESS.md")) txt = `${txt.trimEnd()}\n\n${POINTER}`;
    if (txt !== before) { writeFileSync(p, txt); touch(f); log(`${f} actualizado`); }
  }

  // 7. init.sh antiguo del repo → shim que llama a npx.
  if (existsSync(at("init.sh")) && readFileSync(at("init.sh"), "utf8").includes(LEGACY_INIT_MARK)) {
    writeFileSync(at("init.sh"), readFileSync(join(PKG_ROOT, "init.sh"), "utf8")); touch("init.sh");
    log("init.sh → shim (llama a npx)");
  }

  // 8. .gitignore y logs que se colaron en git.
  const gi = existsSync(at(".gitignore")) ? readFileSync(at(".gitignore"), "utf8") : "";
  const missing = GITIGNORE.filter((l) => !gi.split(/\r?\n/).includes(l));
  if (missing.length) { touch(".gitignore"); writeFileSync(at(".gitignore"), `${gi}${gi && !gi.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`); log(`.gitignore: ${missing.join(", ")}`); }
  for (const d of [".harness/logs", ".harness/frozen", ".harness/harness-state.json"]) {
    try { if (git(["ls-files", "--", d]).trim()) { git(["rm", "-r", "-q", "--cached", "--", d]); log(`${d} sacado del índice de git (los archivos se quedan)`); } } catch {}
  }

  // 9. Subagentes de Claude Code para los roles con contexto limpio (gestionados: se regeneran).
  for (const name of installAgents(at(".claude/agents"))) { touch(`.claude/agents/${name}.md`); log(`subagente ${name}`); }

  // 10. Hook de Claude Code.
  const hookRes = installHook(at(".claude/settings.json"));
  if (hookRes && !hookRes.startsWith("⚠️")) touch(".claude/settings.json");
  if (hookRes) log(hookRes);

  // Solo los que de verdad cambiaron respecto a git (copiar un fichero idéntico no cuenta).
  const changed = new Set(git(["status", "--porcelain", "-uall", "--", ...touched]).split("\n").filter(Boolean).map((l) => l.slice(3).trim().replace(/^"|"$/g, "")));
  const files = [...touched].filter((p) => changed.has(p));
  return { legacy, notes, files };
}

export const BUILTIN_GATES = ["diff-scope", "frozen-tests", "acceptance", "tasks-complete"];

// { ruta relativa a .harness/: hash } de los ficheros que instala el paquete.
function manifest(dir, prefix = "") {
  const out = {};
  for (const name of readdirSync(dir)) {
    const p = join(dir, name), rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(p).isDirectory()) Object.assign(out, manifest(p, rel)); else out[rel] = hashFile(p);
  }
  return out;
}
const hashFile = (p) => "sha256:" + createHash("sha256").update(readFileSync(p)).digest("hex");
function backupLocalChanges(root) {
  const mPath = join(root, ".harness/MANIFEST.json");
  if (!existsSync(mPath)) return [];
  const old = JSON.parse(readFileSync(mPath, "utf8"));
  const changed = Object.entries(old).filter(([rel, h]) => existsSync(join(root, ".harness", rel)) && hashFile(join(root, ".harness", rel)) !== h).map(([rel]) => rel);
  for (const rel of changed) {
    const dst = join(root, ".harness/local-changes", rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(root, ".harness", rel), dst);
  }
  return changed;
}

function copyTree(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) {
    const s = join(src, name), d = join(dst, name);
    if (statSync(s).isDirectory()) copyTree(s, d); else copyFileSync(s, d);
  }
}
const writeJson = (p, o) => writeFileSync(p, JSON.stringify(o, null, 2) + "\n");
function appendOnce(path, marker, lines) {
  const cur = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (cur.includes(marker)) return;
  writeFileSync(path, `${cur.trimEnd()}\n\n${lines.join("\n")}\n`);
}
function readSpecRules(p) { try { return { ...DEFAULT_RULES, ...JSON.parse(readFileSync(p, "utf8")).rules }; } catch { return DEFAULT_RULES; } }

// Arregla lo que la versión bash generaba mal, sin tocar comandos personalizados.
export function migrateGates(cfg, detected) {
  const changes = [];
  for (const g of cfg.gates ?? []) {
    if (typeof g.cmd === "string" && /--format\s+unix/.test(g.cmd)) {
      g.cmd = g.cmd.replace(/\s*--format\s+unix/, "") + (g.cmd.includes("--max-warnings") ? "" : " --max-warnings 0");
      delete g.maxWarnings; delete g.warningPattern;
      changes.push(`${g.name}: '--format unix' (eliminado en ESLint 9) → '--max-warnings 0'`);
    }
  }
  if (!cfg.testFileCmd && detected.testFileCmd) { cfg.testFileCmd = detected.testFileCmd; changes.push(`testFileCmd añadido: ${detected.testFileCmd}`); }
  return changes;
}

// Roles que se lanzan como subagente (contexto limpio). El implementador es el propio agente de la sesión.
export const AGENTS = {
  "spec-critic": { tools: "Read, Grep, Glob, Write, Edit", description: "Crítica adversarial del acceptance de una feature SDD con contexto limpio. Úsalo tras `spec.mjs critique <id>`, antes de `spec.mjs answer`. Pásale solo el id de la feature." },
  "test-author": { tools: "Read, Grep, Glob, Write, Edit, Bash", description: "Escribe los tests de aceptación (en rojo) de una feature SDD en fase testing, sin ver la implementación. Pásale solo el id de la feature." },
  "diff-reviewer": { tools: "Read, Grep, Glob, Bash, Write", description: "Revisa con contexto limpio el diff de una feature SDD en review_pending contra su spec y escribe progress/diffreview_<name>.md. Pásale solo el id de la feature." },
  "verifier": { tools: "Read, Grep, Glob, Bash, Write", description: "Prueba usando la app (no con tests) que una feature SDD en review_pending funciona: sigue docs/FEATURE_MAP.md y la herramienta de verificación y escribe progress/proof_<name>.md con una prueba por criterio. Pásale solo el id." },
  "breaker": { tools: "Read, Grep, Glob, Bash, Write", description: "Agente nuevo que intenta romper una feature SDD en review_pending desde un ángulo (build, usarlo todo, condiciones malas, leer el cambio) y añade sus hallazgos con prueba a progress/breakreview_<name>.md. Lanza varios en paralelo, uno por ángulo." },
  "weeder": { tools: "Read, Grep, Glob, Bash, Edit, Write", description: "Rutina: quita del código viejo los ejemplos que incumplen las lecciones cerradas de docs/LESSONS.md (unas pocas cada vez), como feature sdd:false." },
};
export function installAgents(dir) {
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [role, meta] of Object.entries(AGENTS)) {
    const body = readFileSync(join(PKG_ROOT, "harness/roles", `${role}.md`), "utf8").trim();
    const file = join(dir, `sdd-${role}.md`);
    const content = `---\nname: sdd-${role}\ndescription: ${meta.description}\ntools: ${meta.tools}\n---\n\n<!-- sddharness:managed — lo regenera \`sddharness upgrade\` desde .harness/roles/${role}.md -->\n\n${body}\n\nAntes de nada, localiza la feature en spec.json y sus ficheros (\`.harness/interviews/<id>-<name>.*\`, \`spec/<id>-<name>/\`). Al terminar, responde con un resumen de 5 líneas como máximo: el detalle va en el fichero que escribes.\n`;
    if (!existsSync(file) || readFileSync(file, "utf8") !== content) { writeFileSync(file, content); written.push(`sdd-${role}`); }
  }
  return written;
}

export function installHook(settingsPath) {
  let settings = {};
  if (existsSync(settingsPath)) {
    try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); }
    catch { return `⚠️  ${settingsPath} no es JSON válido: añade a mano el hook PreToolUse "${HOOK_CMD}".`; }
  }
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  const present = JSON.stringify(settings.hooks.PreToolUse).includes(".harness/hooks/guard.mjs");
  if (present) return null;
  settings.hooks.PreToolUse.push({ matcher: "Edit|Write|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: HOOK_CMD }] });
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeJson(settingsPath, settings);
  return "hook guard añadido a .claude/settings.json";
}

const GATE_DOC = {
  "diff-scope": "solo archivos del scope aprobado",
  "tasks-complete": "todas las casillas de `spec/<id>-<name>/tasks.md` marcadas",
  "acceptance": "tests congelados ejecutados con su comando",
  "frozen-tests": "tests congelados sin modificar",
};
export function renderHarness(cfg, rules) {
  const tpl = readFileSync(join(PKG_ROOT, "templates/HARNESS.md"), "utf8");
  const gates = [
    ...(cfg.gates ?? []).map((g) => `- \`${g.name}\`${g.cmd ? `: \`${g.cmd}\`` : GATE_DOC[g.name] ? `: ${GATE_DOC[g.name]}` : ": ⚠️ sin cmd y no es integrado"}${g.blocking === false ? " (no bloqueante)" : ""}`),
    "- `frozen-tests`: en features test-first, los tests de aceptación no cambian tras `tests-ready`",
    ...Object.entries(cfg.testFileCmds ?? {}).map(([g, c]) => `- Tests \`${g}\` (rojo de \`tests-ready\` y gate \`acceptance\`): \`${c}\``),
    cfg.testFileCmd ? `- Resto de tests (rojo y \`acceptance\`): \`${cfg.testFileCmd}\`` : Object.keys(cfg.testFileCmds ?? {}).length ? "" : "- Rojo de `tests-ready`: suite entera (sin comando por fichero; configúralo con `spec.mjs test-cmd`)",
    "- `acceptance`: en features test-first, `--verify` ejecuta siempre los tests congelados con su comando, los recoja o no la suite",
  ].filter(Boolean).join("\n");
  const branches = `Se trabaja en \`${rules.trunk ?? "main"}\` y el harness commitea cada feature ahí (\`feat(<name>)\`). Las reglas propias del repo sobre ramas, push y despliegue están en \`docs/CONVENTIONS.md\`.`;
  return tpl.replace("{{VERSION}}", VERSION).replace("{{GATES}}", gates).replace("{{BRANCHES}}", branches);
}

const SEEDS = {
  "docs/README.md": `# docs/ — Memoria durable del proyecto

- \`ARCHITECTURE.md\` — visión general, componentes, flujo de datos.
- \`DECISIONS.md\` — registro de decisiones (ADR). El harness añade entradas al aprobar specs.
- \`CONVENTIONS.md\` — convenciones de código, comandos, ramas y despliegue **propias de este repo**.

El agente lee esta carpeta antes de implementar.
`,
  "docs/ARCHITECTURE.md": `# Arquitectura

> El agente lo lee antes de implementar. Mantén aquí el contexto que no cabe en una feature concreta.

## Visión general

Producto/proyecto:

Usuarios principales:

Objetivo no negociable:

## Componentes

- (rellenar) Componente:
  - Responsabilidad:
  - Entradas/salidas:

## Integraciones externas

- (rellenar) Servicio/API — contrato, credenciales/config, entorno local/CI.

## Restricciones conocidas

- (rellenar)

<!-- Los specs aprobados se anexan debajo con marcadores harness:<id>. -->
`,
  "docs/DECISIONS.md": `# Decisiones (ADR)

Formato por entrada: **fecha · título** — contexto, decisión y consecuencias.
El harness añade entradas al aprobar un spec; el agente añade las decisiones de arquitectura que tome al implementar.

<!-- Nuevas entradas debajo -->
`,
  "docs/CONVENTIONS.md": `# Convenciones

> Reglas propias de este repo. HARNESS.md lo regenera el harness; esto no.

## Comandos

- Instalar:
- Lint:
- Typecheck/build:
- Test:
- Dev server:

## Estilo de código

- (rellenar)

## Reglas de tests

- (rellenar)

## Ramas, push y despliegue

- (rellenar)

## Verificación

> Cómo usa la app un agente, como un usuario. La usan sdd-verifier y sdd-breaker.

- Levantar la app:
- Herramienta (p. ej. Playwright en web, Maestro en móvil, un script de CLI):
- Dónde dejar las pruebas: \`.harness/proof/<feature>/\`
`,
  "docs/FEATURE_MAP.md": `# Mapa de funcionalidades

> Lo que puede hacer un usuario, cómo se llega y qué tiene que ser verdad. Lo usan el verificador (sdd-verifier)
> y el enjambre (sdd-breaker) para usar la app como un usuario. Una página por funcionalidad; corta y concreta.

## (ejemplo) Enviar una foto

- Cómo se llega: pegar, arrastrar o el botón +.
- Tiene que ser verdad: aparece en el chat y sigue ahí tras reiniciar.
- Cómo verificarlo: \`<comando de la herramienta de verificación>\`
`,
  "docs/LESSONS.md": "# Lecciones\n\n> Cada corrección del dev se convierte en un check, para que el siguiente agente no pueda repetirla.\n> Orden: cambiar el diseño > lint, test o regla del guard > regla escrita. Una lección abierta es un error que todavía se puede repetir.\n",
  "spec/README.md": `# spec/ — Specs aprobados

\`spec.json\` (raíz) es la cola viva. Aquí queda el spec aprobado de cada feature en \`<id>-<name>/\`:
\`requirements.md\` (qué), \`design.md\` (cómo, decisiones y revisión adversarial) y \`tasks.md\` (fases y checklist).
Los genera \`spec.mjs approve\`.
`,
  "progress/README.md": `# progress/ — Memoria de ejecución

- \`current.md\` — feature en curso y siguiente acción (se sobrescribe).
- \`history.md\` — historial de cierres.
- \`impl_<name>.md\` — intentos de implementación.
- \`review_<name>.md\` — checkpoints de gates y SDD.
- \`diffreview_<name>.md\` — revisión del diff con contexto limpio (la escribe el rol diff-reviewer).
`,
  "progress/current.md": "# Sesión actual\n\nSin feature en curso todavía.\n",
  "progress/history.md": "# Historial de sesiones\n",
};
