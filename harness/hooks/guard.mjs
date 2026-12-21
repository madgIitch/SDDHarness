#!/usr/bin/env node
// Hook PreToolUse de Claude Code (Edit|Write|MultiEdit|NotebookEdit). Hace cumplir el flujo mientras el
// agente trabaja, no solo al final: bloquea (exit 2, el mensaje le llega al agente) ediciones que no tocan.
//  - spec.json, gates, scripts del harness y .claude/settings.json: nunca a mano (aprobar, relajar gates o
//    desactivar este hook es cosa del dev). El resto de .harness/ (scripts o tests del repo) sigue las fases.
//  - Sin feature en curso: solo memoria (docs/, spec/, progress/, entrevistas).
//  - testing: solo tests (y test_support). in_progress: scope aprobado, sin tocar los tests congelados.
// Modo en spec.json → rules.guard: "block" (por defecto) | "warn" | "off". HARNESS_GUARD=off lo desactiva.
import { readFileSync, existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { matchesAny as any, PROTECTED, DEFAULT_RULES } from "../common.mjs";

const MEMORY = ["docs/", "spec/", "progress/", ".harness/interviews/"];

function decide(rel, spec) {
  if (any(rel, MEMORY)) return null;
  if (any(rel, PROTECTED)) return `${rel} es del harness: los cambios de estado van por \`node .harness/spec.mjs …\` y los gates los cambia el dev.`;
  const rules = spec.rules ?? {};
  const tests = rules.test_patterns ?? DEFAULT_RULES.test_patterns;
  const features = spec.features ?? [];
  const active = features.filter((f) => f.status === "testing" || f.status === "in_progress");
  if (!active.length) {
    const review = features.find((f) => f.status === "review_pending");
    return review
      ? `La feature ${review.id} está en review_pending: no se edita código hasta cerrarla (spec.mjs done) o revertirla.`
      : "No hay feature en curso. El dev aprueba un spec y se empieza con `node .harness/spec.mjs start <id>` (para cambios pequeños, una feature sdd:false).";
  }
  // Un test congelado no se toca, sea de la feature que sea.
  const frozenBy = active.find((f) => f.frozen_tests && Object.prototype.hasOwnProperty.call(f.frozen_tests, rel));
  if (frozenBy && frozenBy.test_amend) return null; // enmienda abierta por el dev
  if (frozenBy) return `${rel} es un test de aceptación congelado de la feature ${frozenBy.id}: no se modifica, se hace pasar. Si está mal, abre una enmienda: node .harness/spec.mjs amend-tests ${frozenBy.id} "motivo" (ver HARNESS.md: cuándo puedes hacerlo solo y cuándo preguntar).`;
  // Con varias features abiertas, basta con que una lo permita (sus scopes no se solapan).
  const reasons = [];
  for (const f of active) {
    if (f.status === "testing") {
      if (any(rel, [...tests, ...(f.test_support ?? [])])) return null;
      reasons.push(`${f.id} está en fase de tests: solo tests (${tests.join(", ")}); cierra con \`spec.mjs tests-ready ${f.id}\``);
    } else {
      const scope = f.scope ?? [];
      if (!scope.length || any(rel, scope)) return null;
      reasons.push(`fuera del scope aprobado de ${f.id}: ${scope.join(", ")}`);
    }
  }
  return `${rel} no lo permite ninguna feature abierta — ${reasons.join("; ")}.`;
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
