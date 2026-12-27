// Utilidades compartidas por los scripts de .harness/. Sin dependencias externas.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

export const SPEC = "spec.json";

// Estados válidos. testing = escribiendo tests de aceptación (rojo); in_progress = implementando.
export const STATUSES = ["pending", "spec_ready", "testing", "in_progress", "review_pending", "done", "blocked", "shelved", "postponed"];
// Fases en las que una feature está "abierta" (cuenta para una-feature-a-la-vez).
export const ACTIVE = ["testing", "in_progress", "review_pending"];

export const DEFAULT_RULES = {
  one_feature_at_a_time: true, // compatibilidad: usa max_active_features
  max_active_features: 1, // features abiertas a la vez (testing, in_progress, review_pending); `spec.mjs max-active <n>`
  require_approved_spec_to_implement: true,
  test_first: true, // tests de aceptación en rojo y congelados antes de implementar
  adversarial_review: true, // answer/approve exigen una crítica adversarial vigente (critique.mjs)
  max_critique_rounds: 2, // ronda 1 busca huecos; ronda 2 solo verifica; después decide el dev (critique --sellar)
  diff_review: true, // `done` exige progress/diffreview_<name>.md con veredicto
  restate_goal: true, // `start` exige el objetivo con palabras del agente y un «hecho cuando» medible
  require_proof: false, // `done` exige progress/proof_<name>.md: prueba de uso real por criterio (rol verifier)
  break_review: false, // `done` exige progress/breakreview_<name>.md: agentes nuevos intentan romperlo (rol breaker)
  test_patterns: ["**/*.test.*", "**/*.spec.*", "**/test_*.py", "**/*_test.py", "**/*_test.go", "test/**", "tests/**", "__tests__/**"],
  guard: "block", // hook de Claude Code: block | warn | off
  trunk: "main",
  max_attempts: 3,
};

// Rutas que el harness permite tocar siempre (memoria y estado propio).
export const ALWAYS = ["docs/", "spec/", "progress/", ".harness/interviews/", "spec.json"];
// Ficheros que instala/regenera `sddharness upgrade`. Un upgrade sin commitear no debe bloquear tests-ready ni diff-scope.
export const MANAGED = ["HARNESS.md", ".harness/VERSION", ".harness/*.mjs", ".harness/hooks/", ".harness/roles/", ".claude/agents/sdd-*.md"];
// Lo que el agente nunca edita a mano (lo hace cumplir el hook guard). El resto de .harness/ es del repo.
export const PROTECTED = ["spec.json", ".harness/*.mjs", ".harness/VERSION", ".harness/gates.config.json", ".harness/hooks/", ".harness/roles/",
  ".harness/frozen/", ".harness/logs/", ".harness/harness-state.json", ".claude/settings.json", ".claude/agents/sdd-*.md"];

// Otro git en marcha (el `git status` del prompt del terminal, el editor, un agente en paralelo) crea
// .git/index.lock un instante. No es un error real: se reintenta con espera creciente (~10 s en total).
const LOCK_RETRIES = Number(process.env.HARNESS_GIT_LOCK_RETRIES ?? 12);
const isLockError = (e) => /index\.lock|\.lock'?:? .*(File exists|existe)|Another git process/i.test(String(e?.stderr ?? e?.message ?? ""));
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function git(args, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return execFileSync("git", args, { stdio: "pipe", encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts }); }
    catch (e) {
      if (!isLockError(e) || attempt >= LOCK_RETRIES) throw e;
      sleep(Math.min(100 * 2 ** attempt, 2000));
    }
  }
}

// Commit de rutas concretas. Devuelve true si commiteó; avisa (no se traga) si falla por otro motivo.
export function commit(paths, message) {
  // Fuera lo que no existe y lo ignorado por .gitignore sin versionar (git add fallaría con todo el lote).
  const list = paths.filter((p) => (existsSync(p) || isTracked(p)) && (isTracked(p) || !isIgnored(p)));
  if (!list.length) return false;
  // Lo que ya estaba en el índice antes de esto (de otra sesión o del dev) no lo tocamos al deshacer.
  const preStaged = new Set(stagedFiles());
  try {
    git(["add", "--", ...list]);
    if (!git(["diff", "--cached", "--name-only", "--", ...list]).trim()) return false;
    git(["commit", "-q", "-m", message, "--", ...list]);
    return true;
  } catch (e) {
    // No dejar nada añadido al índice por nosotros: se colaría en el siguiente commit de cualquiera.
    const added = stagedFiles().filter((p) => !preStaged.has(p) && list.some((l) => p === l || p.startsWith(l.endsWith("/") ? l : `${l}/`)));
    if (added.length) { try { git(["reset", "-q", "--", ...added]); } catch {} }
    const why = String(e.stderr || e.message).trim().split("\n")[0];
    // El estado ya está guardado en disco: decir exactamente cómo completar el commit, sin dejarlo a la intuición.
    console.warn(`⚠️  Estado guardado, pero NO se pudo commitear (${message}): ${why}`);
    if (isLockError(e)) console.warn("   Sigue habiendo otro git en marcha. Si no hay ninguno, borra .git/index.lock (es un resto de un git que se cortó).");
    console.warn(`   Para completar el commit: git add -- ${list.join(" ")} && git commit -m ${JSON.stringify(message)} -- ${list.join(" ")}`);
    console.warn("   (el índice queda como estaba: no se ha dejado nada añadido)");
    process.exitCode = 3; // 3 = hecho, pero falta el commit (no repetir el comando)
    return false;
  }
}
function stagedFiles() { try { return git(["diff", "--cached", "--name-only"]).split("\n").filter(Boolean).map(toPosix); } catch { return []; } }
function isIgnored(p) { try { git(["check-ignore", "-q", "--", p]); return true; } catch { return false; } }
function isTracked(p) { try { git(["ls-files", "--error-unmatch", "--", p]); return true; } catch { return false; } }

export function loadSpec() {
  const spec = JSON.parse(readFileSync(SPEC, "utf8"));
  spec.rules = { ...DEFAULT_RULES, ...(spec.rules ?? {}) };
  spec.features ??= [];
  return spec;
}
export function saveSpec(spec) { writeFileSync(SPEC, JSON.stringify(spec, null, 2) + "\n"); }

export function feature(spec, id) {
  const f = spec.features.find((x) => String(x.id) === String(id));
  if (!f) throw new Error(`Feature ${id} no existe`);
  return f;
}

// Dependencias que aún no están en done.
export function pendingDeps(spec, f) {
  return (f.dependencies ?? []).filter((d) => {
    const dep = spec.features.find((x) => String(x.id) === String(d));
    return !dep || dep.status !== "done";
  });
}

// Límite de features abiertas a la vez. `one_feature_at_a_time: false` sin límite explícito = sin límite (compatibilidad).
export function maxActive(spec) {
  const n = spec.rules.max_active_features;
  if (spec.rules.one_feature_at_a_time === false && (n == null || n === 1)) return Infinity;
  return Number.isInteger(n) && n > 0 ? n : 1;
}
export const activeFeatures = (spec, except = null) => spec.features.filter((x) => x !== except && ACTIVE.includes(x.status));
// Feature abierta que impide empezar `f` porque se alcanzó el límite, o null.
export function otherActive(spec, f) {
  const others = activeFeatures(spec, f);
  return others.length >= maxActive(spec) ? others[0] : null;
}

// Lo que "reclama" una feature en el árbol: su scope, sus tests congelados, su carpeta de spec y su entrevista.
export const claims = (f) => [...(f.scope ?? []), ...Object.keys(f.frozen_tests ?? {}), `spec/${f.id}-${f.name}/`, `.harness/interviews/${f.id}-${f.name}*`];
const hasTag = (path, id) => { try { return new RegExp(`(?:\\[|@req\\s+)${escapeRe(id)}/R\\d+\\b`).test(readFileSync(path, "utf8")); } catch { return false; } };
// ¿Es de otra feature abierta? Con varias en paralelo, sus ficheros sin commitear no son de esta.
// Incluye los tests que está escribiendo otra feature en fase testing (llevan su etiqueta aunque aún no estén congelados).
export function claimedByOthers(spec, f, path) {
  return activeFeatures(spec, f).some((o) => matchesAny(path, claims(o))
    || (o.status === "testing" && matchesAny(path, spec.rules?.test_patterns ?? DEFAULT_RULES.test_patterns) && hasTag(path, o.id)));
}

// Lo que el commit feat(<name>) de una feature se puede llevar: lo suyo y la memoria compartida.
// Con scope declarado, nada de fuera (trabajo de otra sesión, cambios del dev, un upgrade sin commitear).
export function ownFiles(spec, f, files) {
  const own = f.scope?.length ? [...claims(f), "docs/", "progress/", "spec.json"] : null;
  return files.filter((p) => !claimedByOthers(spec, f, p) && (!p.startsWith(".harness/interviews/") || matchesAny(p, claims(f))) && (!own || matchesAny(p, own)));
}
// Dos scopes se solapan si alguna entrada de uno encaja con alguna del otro (o son la misma).
export function scopesOverlap(a, b) {
  for (const pa of a.scope ?? []) for (const pb of b.scope ?? []) {
    if (pa === pb || matchesPattern(pa, pb) || matchesPattern(pb, pa)) return `${pa} ↔ ${pb}`;
    const da = pa.replace(/\*.*$/, ""), db = pb.replace(/\*.*$/, ""); // prefijos fijos de los globs
    if (da && db && (da.startsWith(db) || db.startsWith(da)) && (da.endsWith("/") || db.endsWith("/"))) return `${pa} ↔ ${pb}`;
  }
  return null;
}

export const sha256 = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
export const fileHash = (p) => (existsSync(p) ? sha256(readFileSync(p)) : null);
export const toPosix = (p) => p.replace(/\\/g, "/");

// Glob: `**/` (cero o más carpetas), `**`, `*` (dentro de una carpeta), `?`; sin comodines, ruta exacta o prefijo con / final.
// Se traduce carácter a carácter: sustituir por pasos rompía `**/` (el `*` de `.*` se volvía a sustituir).
export function globToRegex(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
export function matchesPattern(path, pattern) {
  path = toPosix(path);
  if (!/[*?]/.test(pattern)) return path === pattern || (pattern.endsWith("/") && path.startsWith(pattern));
  return globToRegex(pattern).test(path);
}
export const matchesAny = (path, patterns) => patterns.some((p) => matchesPattern(path, p));

// Archivos cambiados respecto a HEAD (modificados, nuevos y borrados), rutas posix relativas.
export function changedFiles() {
  return git(["status", "--porcelain", "-uall"]).split("\n").filter(Boolean).map((l) => {
    let p = l.slice(3).trim();
    if (p.includes(" -> ")) p = p.split(" -> ")[1];
    if (p.startsWith('"') && p.endsWith('"')) p = JSON.parse(p);
    return toPosix(p);
  });
}

// Ficheros cambiados desde un commit (commiteados después o sin commitear) más los no versionados.
// Sin commit base, equivale a changedFiles().
export function changedSince(base) {
  if (!base) return changedFiles();
  const tracked = git(["diff", "--name-only", base]).split("\n").filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
  return [...new Set([...tracked, ...untracked].map(toPosix))];
}

// Commit en el que empezó la feature: el guardado en `start` o, para features empezadas con una versión
// anterior, el de su `approve` (el harness siempre lo commitea, y los tests se escriben después).
export function featureBase(f) {
  if (f.start_commit) { try { git(["cat-file", "-e", `${f.start_commit}^{commit}`]); return f.start_commit; } catch {} }
  try {
    const approved = git(["log", "-1", "--format=%H", "-F", `--grep=spec: approve #${f.id} ${f.name}`]).trim();
    if (approved) return approved;
  } catch {}
  return null;
}

export function readGatesConfig() {
  return JSON.parse(readFileSync(new URL("./gates.config.json", import.meta.url), "utf8"));
}

export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
