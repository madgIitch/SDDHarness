#!/usr/bin/env node
// Hook PreToolUse de Claude Code (Edit|Write|MultiEdit|NotebookEdit). Hace cumplir el flujo mientras el
// agente trabaja, no solo al final: bloquea (exit 2, el mensaje le llega al agente) ediciones que no tocan.
//  - spec.json, gates y scripts del harness: nunca a mano (aprobar o relajar gates es cosa del dev).
//  - Sin feature en curso: solo memoria (docs/, spec/, progress/, entrevistas).
//  - testing: solo tests (y test_support). in_progress: scope aprobado, sin tocar los tests congelados.
// Modo en spec.json → rules.guard: "block" (por defecto) | "warn" | "off". HARNESS_GUARD=off lo desactiva.
import { readFileSync, existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

const MEMORY = ["docs/", "spec/", "progress/", ".harness/interviews/"];
const PROTECTED = ["spec.json", ".harness/"]; // .harness/interviews/ se permite arriba
const DEFAULT_TESTS = ["**/*.test.*", "**/*.spec.*", "**/test_*.py", "**/*_test.py", "**/*_test.go", "test/**", "tests/**", "__tests__/**"];

function match(path, pattern) {
  if (!pattern.includes("*")) return path === pattern || (pattern.endsWith("/") && path.startsWith(pattern));
  const re = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*\//g, "(?:.*/)?").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*");
  return new RegExp(`^${re}$`).test(path);
}
const any = (p, list) => list.some((x) => match(p, x));

function decide(rel, spec) {
  if (any(rel, MEMORY)) return null;
  if (any(rel, PROTECTED)) return `${rel} es del harness: los cambios de estado van por \`node .harness/spec.mjs …\` y los gates los cambia el dev.`;
  const rules = spec.rules ?? {};
  const tests = rules.test_patterns ?? DEFAULT_TESTS;
  const active = (spec.features ?? []).find((f) => f.status === "testing" || f.status === "in_progress");
  if (!active) {
    const review = (spec.features ?? []).find((f) => f.status === "review_pending");
    return review
      ? `La feature ${review.id} está en review_pending: no se edita código hasta cerrarla (spec.mjs done) o revertirla.`
      : "No hay feature en curso. El dev aprueba un spec y se empieza con `node .harness/spec.mjs start <id>` (para cambios pequeños, una feature sdd:false).";
  }
  if (active.status === "testing") {
    if (any(rel, [...tests, ...(active.test_support ?? [])])) return null;
    return `Feature ${active.id} en fase de tests: solo se escriben tests (${tests.join(", ")}). Cierra la fase con \`spec.mjs tests-ready ${active.id}\`.`;
  }
  if (active.frozen_tests && Object.prototype.hasOwnProperty.call(active.frozen_tests, rel)) {
    return `${rel} es un test de aceptación congelado de la feature ${active.id}: no se modifica, se hace pasar.`;
  }
  const scope = active.scope ?? [];
  if (scope.length && !any(rel, scope)) return `${rel} está fuera del scope aprobado de la feature ${active.id}: ${scope.join(", ")}.`;
  return null;
}

function main() {
  if (process.env.HARNESS_GUARD === "off") return 0;
  let input;
  try { input = JSON.parse(readFileSync(0, "utf8")); } catch { return 0; }
  const target = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
  if (!target) return 0;
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  if (!existsSync(resolve(root, "spec.json"))) return 0;
  const rel = relative(root, isAbsolute(target) ? target : resolve(root, target)).replace(/\\/g, "/");
  if (!rel || rel.startsWith("../") || isAbsolute(rel)) return 0; // fuera del repo
  let spec;
  try { spec = JSON.parse(readFileSync(resolve(root, "spec.json"), "utf8")); } catch { return 0; }
  const mode = spec.rules?.guard ?? "block";
  if (mode === "off") return 0;
  const reason = decide(rel, spec);
  if (!reason) return 0;
  process.stderr.write(`[sddharness] ${reason}\n`);
  return mode === "warn" ? 0 : 2;
}
process.exit(main());
