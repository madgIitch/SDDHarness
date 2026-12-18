import { spawnSync } from "node:child_process";

// El harness NO lanza ningún LLM por defecto: el agente de la sesión (el que lee HARNESS.md) entrevista,
// escribe tests e implementa. Único uso de runAgent: el modo desatendido del orquestador, que delega en
// HARNESS_AGENT_CMD (cualquier CLI que lea el prompt por stdin; HARNESS_AGENT_WRITE=1 = puede editar).
// Cada llamada es un proceso nuevo: contexto limpio por fase, que es lo que queremos para los roles.
const TIMEOUT = Number(process.env.HARNESS_TIMEOUT_MS || 900000); // 15 min por corrida

export function runAgent(prompt, { write = false } = {}) {
  const cmd = process.env.HARNESS_AGENT_CMD;
  if (!cmd) {
    throw new Error("No hay agente externo configurado (HARNESS_AGENT_CMD).\n" +
      "Trabaja la feature en tu sesión: spec.mjs start <id> → tests-ready <id> → orchestrator.mjs --verify <id>");
  }
  const res = spawnSync(cmd, {
    input: prompt, encoding: "utf8", shell: true, timeout: TIMEOUT,
    maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, HARNESS_AGENT_WRITE: write ? "1" : "0" },
  });
  if (res.error) throw new Error(`No se pudo lanzar HARNESS_AGENT_CMD (${cmd}): ${res.error.message}`);
  if (res.status !== 0) throw new Error(`HARNESS_AGENT_CMD salió con código ${res.status}:\n${res.stdout || ""}`);
  return { text: (res.stdout || "").trim(), cost: null };
}
