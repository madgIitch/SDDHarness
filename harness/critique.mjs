// Crítica adversarial del acceptance, en su propio fichero y ligada a la versión exacta del acceptance.
// La escribe un agente con contexto limpio (subagente sdd-spec-critic o sesión nueva). Ningún comando
// determinista puede probar quién la escribió; lo que sí garantiza esto es que:
//   - no se puede aprobar sin crítica, ni con una crítica de un acceptance anterior (caduca por hash);
//   - cada punto dice a qué criterio afecta, así que "todo bien" sin más no vale;
//   - las rondas anteriores quedan archivadas y el dev ve las suposiciones antes de aprobar.
import { readFileSync, writeFileSync, existsSync, renameSync, readdirSync, mkdirSync } from "node:fs";
import { sha256 } from "./common.mjs";

const IDIR = ".harness/interviews";
const base = (f) => `${f.id}-${f.name}`;
export const critiquePath = (f) => `${IDIR}/${base(f)}.critique.md`;
export const acceptanceHash = (acceptance) => sha256(JSON.stringify((acceptance ?? []).map((a) => String(a).trim())));

const NONE = /^✅\s*sin ambigüedades bloqueantes:\s*(.*)$/i;
const ITEM = /^(✅|⚠️)\s*\[(R\d+(?:\s*,\s*R\d+)*)\]\s*(.+)$/;

export function parseCritique(md) {
  const hash = md.match(/^acceptance_hash:\s*(sha256:[0-9a-f]+)\s*$/m)?.[1] ?? null;
  const sealed = md.match(/^sellada:\s*(.+)$/m)?.[1] ?? null;
  const body = (md.split("\n## Puntos")[1] ?? "").split("\n## ")[0];
  const items = body.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim());
  return { hash, items, sealed };
}

export function archivedRounds(f) {
  if (!existsSync(IDIR)) return 0;
  return readdirSync(IDIR).filter((n) => n.startsWith(`${base(f)}.critique-`) && n.endsWith(".md")).length;
}

/** Valida la crítica contra el acceptance actual. Devuelve { ok, exists, stale, problems[], items[], assumptions[], rounds }. */
export function validateCritique(f, acceptance) {
  const p = critiquePath(f);
  const rounds = archivedRounds(f) + (existsSync(p) ? 1 : 0);
  if (!existsSync(p)) return { ok: false, exists: false, stale: false, problems: [`Falta la crítica adversarial (${p}).`], items: [], assumptions: [], rounds };
  const { hash, items, sealed } = parseCritique(readFileSync(p, "utf8"));
  const problems = [];
  const stale = hash !== acceptanceHash(acceptance);
  if (stale) problems.push("La crítica es de otra versión del acceptance (cambió después de criticarlo).");
  if (!items.length) problems.push('La sección "## Puntos" está vacía.');
  const n = (acceptance ?? []).length;
  for (const item of items) {
    if (item.startsWith("❓")) { problems.push(`Pendiente: ${item}`); continue; }
    const none = item.match(NONE);
    if (none) {
      if (items.length > 1) problems.push(`"sin ambigüedades bloqueantes" no puede ir junto a otros puntos: ${item}`);
      else if (none[1].trim().length < 20) problems.push(`Justifica por qué no hay ambigüedades (mínimo 20 caracteres): ${item}`);
      continue;
    }
    const m = item.match(ITEM);
    if (!m) { problems.push(`Formato no válido (usa "✅ [R2] resuelta: …", "⚠️ [R2,R3] suposición: …" o "❓ [R2] …"): ${item}`); continue; }
    const bad = m[2].split(",").map((r) => Number(r.trim().slice(1))).filter((k) => k < 1 || k > n);
    if (bad.length) problems.push(`Criterio inexistente (${bad.map((k) => `R${k}`).join(", ")}; hay R1…R${n}): ${item}`);
  }
  const assumptions = items.filter((i) => i.startsWith("⚠️"));
  return { ok: problems.length === 0, exists: true, stale, problems, items, assumptions, rounds, sealed };
}

/**
 * Prepara la plantilla para el crítico. Si ya hay una crítica del mismo acceptance, la deja.
 * Si es de un acceptance anterior, la archiva como ronda (…critique-<n>.md) y crea una nueva.
 */
export function prepareCritique(f, acceptance, { maxRounds = 2 } = {}) {
  mkdirSync(IDIR, { recursive: true });
  const p = critiquePath(f);
  const hash = acceptanceHash(acceptance);
  let previous = null;
  if (existsSync(p)) {
    previous = parseCritique(readFileSync(p, "utf8"));
    if (previous.hash === hash) return { path: p, created: false, archived: null, round: archivedRounds(f) + 1 };
  }
  const round = archivedRounds(f) + (previous ? 2 : 1);
  if (round > maxRounds) return { path: p, refused: true, round: round - 1 };
  let archived = null;
  if (previous) { archived = `${IDIR}/${base(f)}.critique-${archivedRounds(f) + 1}.md`; renameSync(p, archived); }
  const verification = round > 1 ? [
    `## Ronda ${round}: verificación`, "",
    "> NO es una ronda nueva de búsqueda. Comprueba solo dos cosas y nada más:",
    "> 1. Que cada punto de la ronda anterior quedó bien resuelto en el acceptance (o aceptado como ⚠️).",
    "> 2. Que esos cambios no han introducido contradicciones nuevas entre criterios.",
    "> Huecos de detalle nuevos que no vengan de esos cambios: como mucho `⚠️ [Rn] menor:` con tu propuesta, nunca ❓.", "",
    "Puntos de la ronda anterior:", "", ...(previous?.items ?? []).map((i) => `- ${i}`), "",
  ] : [];
  writeFileSync(p, [
    `# Crítica adversarial · ${f.id} · ${f.title ?? f.name} · ronda ${round} de ${maxRounds} como máximo`, "",
    `acceptance_hash: ${hash}`,
    "revisor: subagente sdd-spec-critic (o sesión nueva con .harness/roles/spec-critic.md)", "",
    "> La escribe un agente con CONTEXTO LIMPIO, que no ha participado en la entrevista. Si el acceptance",
    "> cambia, esta crítica caduca: se vuelve a correr `spec.mjs critique` y se relanza el crítico.", "",
    ...verification,
    "## Acceptance revisado", "", ...(acceptance ?? []).map((a, i) => `R${i + 1}. ${a}`), "",
    "## Puntos", "",
    "> Un punto por línea: `- ❓ [R2] <ambigüedad bloqueante + propuesta>` · `- ✅ [R2] resuelta: …` · `- ⚠️ [R2,R5] suposición: …` · `- ⚠️ [R3] menor: …`.",
    "> Si de verdad no hay ninguna: `- ✅ sin ambigüedades bloqueantes: <por qué>` (solo).", "",
    "- ❓ pendiente: crítica sin hacer", "",
  ].join("\n"));
  return { path: p, created: true, archived, round };
}

/**
 * El dev da por buena la crítica actual para el acceptance actual sin otra ronda: los cambios del acceptance
 * solo aplican lo que se decidió en esta crítica. Exige que no quede ningún ❓ y deja constancia (approve lo muestra).
 */
export function sealCritique(f, acceptance) {
  const p = critiquePath(f);
  if (!existsSync(p)) return { ok: false, problems: [`No hay crítica que sellar (${p}).`] };
  const res = validateCritique(f, acceptance);
  const problems = res.problems.filter((x) => !x.startsWith("La crítica es de otra versión"));
  if (problems.length) return { ok: false, problems };
  const by = process.env.USER || process.env.USERNAME || "dev";
  let md = readFileSync(p, "utf8").replace(/^acceptance_hash:.*$/m, `acceptance_hash: ${acceptanceHash(acceptance)}`).replace(/^sellada:.*\n/m, "");
  md = md.replace(/^(acceptance_hash:.*)$/m, `$1\nsellada: ${new Date().toISOString().slice(0, 10)} por ${by}, ronda ${res.rounds}${res.stale ? "; el acceptance cambió después de la crítica y el crítico no revisó esos cambios" : ""}`);
  writeFileSync(p, md);
  return { ok: true, problems: [], stale: res.stale, rounds: res.rounds };
}
