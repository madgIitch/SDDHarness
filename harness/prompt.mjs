// Prompts del modo desatendido. Cada fase arranca con su rol (.harness/roles/*.md) y contexto limpio.
import { readFileSync, existsSync } from "node:fs";
import { reqTag } from "./testfirst.mjs";

const role = (name) => {
  const p = new URL(`./roles/${name}.md`, import.meta.url);
  return existsSync(p) ? readFileSync(p, "utf8").trim() + "\n\n---\n" : "";
};
const header = (task) => [
  `Feature id: ${task.id}  name: ${task.name}`,
  `Título: ${task.title}`,
  `Descripción: ${task.description ?? ""}`,
  `Spec completo: spec/${task.id}-${task.name}/ (requirements.md, design.md, tasks.md). Contexto del repo: docs/.`,
  "Criterios de aceptación:",
  ...(task.acceptance ?? []).map((a, i) => `  R${i + 1}. ${a}`),
];

export function buildTestPrompt(task) {
  return [role("test-author"), ...header(task),
    `Escribe SOLO tests (nada de código de producción). Al menos un test por criterio, con la etiqueta ${reqTag(task.id, 1)} … en su nombre.`,
    "Los tests deben FALLAR ahora (la feature no existe todavía) y pasar cuando esté bien implementada.",
    "No hagas commits.",
  ].join("\n");
}
export function buildTestRetryPrompt(task, problems, attempt) {
  return [buildTestPrompt(task), `\n--- INTENTO ${attempt}: tests-ready rechazó los tests ---`, ...problems.map((p) => `- ${p}`)].join("\n");
}

export function buildInitialPrompt(task) {
  return [role("implementer"), ...header(task),
    task.scope?.length ? `SOLO puedes tocar: ${task.scope.join(", ")} (además de docs/ y spec/ para registrar decisiones y marcar tareas).` : "",
    task.frozen_tests ? `Tests de aceptación CONGELADOS (no los modifiques; haz que pasen): ${Object.keys(task.frozen_tests).join(", ")}` : "Escribe tests que cubran los criterios de aceptación.",
    `Marca [x] en spec/${task.id}-${task.name}/tasks.md las tareas que completes.`,
    "Si tomas una decisión de arquitectura relevante, añádela como entrada nueva en docs/DECISIONS.md.",
    "Reglas: no hagas commits (lo hace el harness), no salgas del scope. Los gates verificarán tu trabajo.",
  ].filter(Boolean).join("\n");
}
export function buildRetryPrompt(task, failure, attempt) {
  return [buildInitialPrompt(task), `\n--- INTENTO ${attempt}: el anterior FALLÓ la verificación ---`, "Salida de los gates. Corrige solo eso, no reescribas todo:", failure].join("\n");
}
