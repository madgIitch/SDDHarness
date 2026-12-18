#!/usr/bin/env node
// Sonido para los hooks de Claude Code. `done` = terminó (Stop); `attention` = necesita tu permiso o respuesta (Notification).
// Linux (PipeWire/PulseAudio, también NixOS), Windows y macOS. Nunca bloquea ni falla: si no hay reproductor, no suena.
// Otro sonido: SDDHARNESS_SOUND_DONE / SDDHARNESS_SOUND_ATTENTION con la ruta de un archivo.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const kind = process.argv[2] === "attention" ? "attention" : "done";
const custom = process.env[kind === "done" ? "SDDHARNESS_SOUND_DONE" : "SDDHARNESS_SOUND_ATTENTION"];
const firstExisting = (paths) => paths.find((p) => p && existsSync(p));

function candidates() {
  if (process.platform === "win32") {
    const media = join(process.env.SystemRoot || "C:\\Windows", "Media");
    const wav = custom || firstExisting(kind === "done"
      ? [join(media, "Windows Notify System Generic.wav"), join(media, "chimes.wav")]
      : [join(media, "Windows Notify Messaging.wav"), join(media, "notify.wav")]);
    const ps = wav
      ? `(New-Object Media.SoundPlayer '${wav.replace(/'/g, "''")}').PlaySync()`
      : `[System.Media.SystemSounds]::${kind === "done" ? "Asterisk" : "Exclamation"}.Play(); Start-Sleep -Milliseconds 700`;
    return [["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps]]];
  }
  if (process.platform === "darwin") {
    const file = custom || `/System/Library/Sounds/${kind === "done" ? "Glass" : "Ping"}.aiff`;
    return [["afplay", [file]]];
  }
  const name = kind === "done" ? "complete.oga" : "message.oga";
  const dirs = [
    ...(process.env.XDG_DATA_DIRS || "").split(":").filter(Boolean).map((d) => join(d, "sounds/freedesktop/stereo")),
    "/run/current-system/sw/share/sounds/freedesktop/stereo", // NixOS
    join(homedir(), ".nix-profile/share/sounds/freedesktop/stereo"),
    "/usr/share/sounds/freedesktop/stereo",
  ];
  const file = custom || firstExisting(dirs.map((d) => join(d, name)));
  const players = file ? [["pw-play", [file]], ["paplay", [file]], ["ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", file]]] : [];
  return [...players, ["canberra-gtk-play", ["-i", kind === "done" ? "complete" : "message"]]];
}

// Prueba reproductores en orden hasta que uno arranque; lo deja sonando en segundo plano y sale.
function play(list) {
  const next = list.shift();
  if (!next) return process.exit(0);
  const child = spawn(next[0], next[1], { detached: true, stdio: "ignore", windowsHide: true });
  child.once("error", () => play(list));
  child.once("spawn", () => { child.unref(); process.exit(0); });
}
process.stdin.resume?.(); process.stdin.on?.("data", () => {}); // el hook manda JSON por stdin; no lo necesitamos
setTimeout(() => process.exit(0), 3000).unref();
play(candidates());
