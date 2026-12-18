// `sddharness sounds on|off`: hooks Stop/Notification de Claude Code a nivel de usuario (~/.claude/settings.json).
// Es configuración tuya, no del repo, así que no se mete en .claude/ de cada proyecto (sonaría por duplicado).
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
// Comandos de sonido que ya hubiera en Stop/Notification (p. ej. un pw-play a mano): se sustituyen para no sonar dos veces.
const SOUND_CMD = /pw-play|paplay|aplay|afplay|ffplay|canberra-gtk-play|SoundPlayer|SystemSounds|sddharness-notify/;
const EVENTS = { Stop: "done", Notification: "attention" };

export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

function strip(settings, pattern) {
  const removed = [];
  for (const ev of Object.keys(EVENTS)) {
    const groups = settings.hooks?.[ev];
    if (!Array.isArray(groups)) continue;
    settings.hooks[ev] = groups.map((g) => {
      const hooks = (g.hooks ?? []).filter((h) => { const hit = pattern.test(String(h.command ?? "")); if (hit) removed.push(`${ev}: ${h.command}`); return !hit; });
      return { ...g, hooks };
    }).filter((g) => g.hooks.length);
    if (!settings.hooks[ev].length) delete settings.hooks[ev];
  }
  return removed;
}

export function sounds(mode = "on") {
  const dir = claudeDir();
  const settingsPath = join(dir, "settings.json");
  mkdirSync(dir, { recursive: true });
  let settings = {};
  if (existsSync(settingsPath)) {
    try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); }
    catch { throw new Error(`${settingsPath} no es JSON válido; arréglalo antes de tocar los hooks.`); }
    copyFileSync(settingsPath, `${settingsPath}.bak`);
  }
  settings.hooks ??= {};
  const removed = strip(settings, mode === "off" ? /sddharness-notify/ : SOUND_CMD);
  const script = join(dir, "sddharness-notify.mjs");
  if (mode !== "off") {
    copyFileSync(join(HERE, "notify.mjs"), script);
    for (const [ev, kind] of Object.entries(EVENTS)) {
      settings.hooks[ev] ??= [];
      settings.hooks[ev].push({ hooks: [{ type: "command", command: `node "${script}" ${kind}` }] });
    }
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  return { settingsPath, script, removed: removed.filter((r) => !r.includes("sddharness-notify")) };
}
