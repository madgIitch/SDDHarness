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
  one_feature_at_a_time: true,
  require_approved_spec_to_implement: true,
  test_first: true, // tests de aceptación en rojo y congelados antes de implementar
  adversarial_review: true, // la entrevista exige "## Revisión adversarial" resuelta
  diff_review: true, // `done` exige progress/diffreview_<name>.md con veredicto
  test_patterns: ["**/*.test.*", "**/*.spec.*", "**/test_*.py", "**/*_test.py", "**/*_test.go", "test/**", "tests/**", "__tests__/**"],
  guard: "block", // hook de Claude Code: block | warn | off
  trunk: "main",
  max_attempts: 3,
};

// Rutas que el harness permite tocar siempre (memoria y estado propio).
export const ALWAYS = ["docs/", "spec/", "progress/", ".harness/interviews/", "spec.json"];

export function git(args, opts = {}) {
  return execFileSync("git", args, { stdio: "pipe", encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
}

// Commit de rutas concretas. Devuelve true si commiteó; avisa (no se traga) si falla por otro motivo.
export function commit(paths, message) {
  const list = paths.filter((p) => existsSync(p) || isTracked(p));
  if (!list.length) return false;
  try {
    git(["add", "--", ...list]);
    if (!git(["diff", "--cached", "--name-only", "--", ...list]).trim()) return false;
    git(["commit", "-q", "-m", message, "--", ...list]);
    return true;
  } catch (e) {
    console.warn(`⚠️  No se pudo commitear (${message}): ${String(e.stderr || e.message).trim().split("\n")[0]}`);
    return false;
  }
}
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

// Otra feature abierta (una a la vez). Devuelve la feature o null.
export function otherActive(spec, f) {
  if (!spec.rules.one_feature_at_a_time) return null;
  return spec.features.find((x) => x !== f && ACTIVE.includes(x.status)) ?? null;
}

export const sha256 = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
export const fileHash = (p) => (existsSync(p) ? sha256(readFileSync(p)) : null);
export const toPosix = (p) => p.replace(/\\/g, "/");

// Glob mínimo: **, *, y prefijos con / final.
export function matchesPattern(path, pattern) {
  path = toPosix(path);
  if (!pattern.includes("*")) return path === pattern || (pattern.endsWith("/") && path.startsWith(pattern));
  if (pattern.endsWith("/**") && !pattern.slice(0, -3).includes("*")) return path.startsWith(pattern.slice(0, -2));
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const re = escaped.replace(/\*\*\//g, "(?:.*/)?").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*");
  return new RegExp(`^${re}$`).test(path);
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

export function readGatesConfig() {
  return JSON.parse(readFileSync(new URL("./gates.config.json", import.meta.url), "utf8"));
}

export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
