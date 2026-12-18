import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sh, BIN } from "./helpers.mjs";

test("sounds on sustituye hooks de sonido previos sin tocar el resto, es idempotente y off los quita", () => {
  const dir = mkdtempSync(join(tmpdir(), "sddh-claude-"));
  const settingsPath = join(dir, "settings.json");
  writeFileSync(settingsPath, JSON.stringify({
    model: "opus",
    hooks: {
      Stop: [{ hooks: [{ type: "command", command: "pw-play /run/current-system/sw/share/sounds/freedesktop/stereo/complete.oga" }] }],
      Notification: [{ hooks: [{ type: "command", command: "notify-send Claude" }] }],
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo pre" }] }],
    },
  }));
  const env = { CLAUDE_CONFIG_DIR: dir };
  let r = sh(dir, process.execPath, [BIN, "sounds", "on"], "", env);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Sustituidos[\s\S]*pw-play/);
  let s = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(s.model, "opus");
  assert.equal(s.hooks.PreToolUse[0].hooks[0].command, "echo pre");
  assert.deepEqual(s.hooks.Stop.flatMap((g) => g.hooks.map((h) => h.command)), [`node "${join(dir, "sddharness-notify.mjs")}" done`]);
  const notif = s.hooks.Notification.flatMap((g) => g.hooks.map((h) => h.command));
  assert.ok(notif.includes("notify-send Claude"), "un hook que no es de sonido se queda");
  assert.ok(notif.some((c) => c.endsWith("attention")));
  assert.ok(existsSync(join(dir, "sddharness-notify.mjs")));
  assert.ok(existsSync(`${settingsPath}.bak`));

  sh(dir, process.execPath, [BIN, "sounds", "on"], "", env);
  s = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(s.hooks.Stop.length, 1, "dos veces seguidas no duplica");

  r = sh(dir, process.execPath, [BIN, "sounds", "off"], "", env);
  assert.equal(r.status, 0, r.out);
  s = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(s.hooks.Stop, undefined);
  assert.deepEqual(s.hooks.Notification.flatMap((g) => g.hooks.map((h) => h.command)), ["notify-send Claude"]);
});

test("el script de sonido nunca bloquea ni falla, aunque no haya reproductor", () => {
  const dir = mkdtempSync(join(tmpdir(), "sddh-notify-"));
  const t0 = Date.now();
  const r = sh(dir, process.execPath, [join(BIN, "../../lib/notify.mjs"), "done"], "{}", { PATH: dir, Path: dir });
  assert.equal(r.status, 0, r.out);
  assert.ok(Date.now() - t0 < 4000);
});
