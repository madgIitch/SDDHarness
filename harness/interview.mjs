// Entrevistas como Markdown editable + parseable. El dev (o el agente con su visto bueno) responde en líneas **R:**.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";

const IDIR = ".harness/interviews";
export const interviewPath = (f) => `${IDIR}/${f.id}-${f.name}.md`;
export const answersHash = (answers) => "sha256:" + createHash("sha256").update(JSON.stringify(answers)).digest("hex");

export const ADV_HEADING = "## Revisión adversarial";
export const ADV_PLACEHOLDER = "- ❓ pendiente: repaso adversarial del acceptance (rol `.harness/roles/spec-critic.md`)";

function normalizeList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (!v) return [];
  return String(v).split(/\n/).map((s) => s.replace(/^[-*]\s*/, "").trim()).filter(Boolean);
}

function section(md, heading) {
  const parts = md.split(`\n${heading}`);
  if (parts.length < 2) return null;
  return parts[1].split("\n## ")[0].replace(/^[^\n]*\n/, ""); // quita el resto de la línea del título
}

// { clave: respuesta } de los bloques "### [clave] pregunta\n**R:** respuesta".
export function parseAnswers(md) {
  const out = {};
  const re = /### \[([^\]]+)\][^\n]*\n+\*\*R:\*\*[ \t]*([\s\S]*?)(?=\n### |\n## |$)/g;
  let m;
  while ((m = re.exec(md))) { const a = m[2].trim(); if (a) out[m[1]] = a; }
  return out;
}
// { clave: pregunta } (sin el sufijo "(resuelto)").
export function parseQuestions(md) {
  const out = {};
  for (const m of md.matchAll(/^### \[([^\]]+)\] ([^\n]*)$/gm)) out[m[1]] = m[2].replace(/\s*\(resuelto\)\s*$/, "").trim();
  return out;
}
// { dim: {addressed, notes} } de los bullets "- ✅/❓ dim — nota".
export function parseDimensions(md) {
  const out = {};
  const body = section(md, "## Cobertura de dimensiones") ?? "";
  for (const m of body.matchAll(/^- (✅|❓) (\w+)\s*—\s*(.*)$/gm)) out[m[2]] = { addressed: m[1] === "✅", notes: m[3].trim() };
  return out;
}
// Revisión adversarial: cada bullet debe empezar por ✅ (resuelta) o ⚠️ (suposición aceptada); ❓ = pendiente.
export function parseAdversarial(md) {
  const raw = section(md, ADV_HEADING);
  if (raw == null) return { present: false, raw: null, items: [], pending: [], ok: false };
  const items = raw.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim());
  const pending = items.filter((i) => !/^(✅|⚠️)/.test(i));
  return { present: true, raw: raw.trimEnd(), items, pending, ok: items.length > 0 && pending.length === 0 };
}

export function readInterview(f) {
  const p = interviewPath(f);
  if (!existsSync(p)) return { answers: {}, questions: {}, dimensions: {}, adversarial: parseAdversarial(""), md: null };
  const md = readFileSync(p, "utf8");
  return { answers: parseAnswers(md), questions: parseQuestions(md), dimensions: parseDimensions(md), adversarial: parseAdversarial(md), md };
}
export function writeInterview(f, md) { mkdirSync(IDIR, { recursive: true }); writeFileSync(interviewPath(f), md); }

/**
 * Renderiza la entrevista. Nunca pierde información: las respuestas de dimensiones ya cubiertas se
 * conservan en "Decisiones registradas" (aunque falten otras), las respuestas a claves que no son
 * dimensiones también, y la revisión adversarial se copia tal cual.
 * res = { dimensions: {dim: {addressed, notes, question}}, scope, acceptance, adversarialRaw }
 */
export function renderInterview(f, res, answers = {}, questions = {}) {
  const dims = res.dimensions || {};
  const open = Object.keys(dims).filter((d) => !dims[d].addressed);
  const title = f.title ?? f.name ?? f.id;
  const L = [`# Entrevista · ${f.id} · ${title}`, "", `- name: \`${f.name ?? title}\``];
  L.push(open.length === 0
    ? `- estado: **dimensiones cubiertas** → crítica adversarial con contexto limpio (\`spec.mjs critique ${f.id}\`) y \`spec.mjs answer ${f.id}\``
    : `- estado: responde los **R:** y corre \`spec.mjs answer ${f.id}\``, "");
  if (open.length) {
    L.push("## Preguntas abiertas", "", "> Escribe la respuesta en la línea `**R:**` de cada bloque.", "");
    open.forEach((d) => L.push(`### [${d}] ${dims[d].question ?? questions[d] ?? "Aclara esta dimensión"}`, "", `**R:** ${answers[d] ?? ""}`, ""));
  }
  const recorded = Object.entries(answers).filter(([k]) => !open.includes(k));
  if (recorded.length) {
    L.push("## Decisiones registradas", "");
    recorded.forEach(([k, v]) => L.push(`### [${k}] ${dims[k]?.question ?? questions[k] ?? ""} (resuelto)`.replace("]  (", "] ("), "", `**R:** ${v}`, ""));
  }
  // La crítica adversarial vive en su propio fichero (critique.mjs). Una sección antigua en la entrevista se conserva tal cual.
  const legacy = res.adversarialRaw?.split("\n").filter((l) => !l.startsWith(">")).join("\n").trim();
  if (legacy && legacy !== ADV_PLACEHOLDER) L.push(ADV_HEADING, "", "> Antigua: la crítica vigente está en el fichero `.critique.md` de esta feature.", "", legacy, "");
  L.push("## Cobertura de dimensiones", "");
  for (const [d, v] of Object.entries(dims)) L.push(`- ${v.addressed ? "✅" : "❓"} ${d} — ${v.notes || (v.addressed ? "ok" : "pendiente")}`);
  L.push("", "## Scope propuesto", "", ...normalizeList(res.scope).map((s) => `- \`${s}\``), "");
  L.push("## Acceptance propuesto", "", ...normalizeList(res.acceptance).map((a, i) => `${i + 1}. ${a}`), "");
  return L.join("\n") + "\n";
}
