import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, addFeatures, fillInterview, fillCritique, spec, git, readJson, FEATURE } from "./helpers.mjs";

const { NODE_TEST_CONTEXT, ...ENV } = process.env;
function specAsync(dir, args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [".harness/spec.mjs", ...args], { cwd: dir, env: { ...ENV, USER: "dev", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...env } });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
    p.on("close", (status) => resolve({ status, out }));
  });
}
function readyToApprove(dir) {
  addFeatures(dir, [FEATURE]);
  spec(dir, "interview", "1"); fillInterview(dir, FEATURE); fillCritique(dir, FEATURE); spec(dir, "answer", "1");
}

test("approve espera a que se libere un index.lock momentáneo y commitea", async () => {
  const dir = makeRepo();
  readyToApprove(dir);
  const lock = join(dir, ".git/index.lock");
  writeFileSync(lock, "");
  setTimeout(() => rmSync(lock, { force: true }), 800); // otro git que termina al rato
  const r = await specAsync(dir, ["approve", "1"]);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /No se pudo commitear/);
  assert.match(git(dir, "log", "-1", "--format=%s"), /spec: approve #1/);
});

test("si el lock no se libera, avisa con el comando exacto y sale con código 3", async () => {
  const dir = makeRepo();
  readyToApprove(dir);
  writeFileSync(join(dir, ".git/index.lock"), "");
  const r = await specAsync(dir, ["approve", "1"], { HARNESS_GIT_LOCK_RETRIES: "2" });
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /Estado guardado, pero NO se pudo commitear/);
  assert.match(r.out, /borra \.git\/index\.lock/);
  assert.match(r.out, /git add -- spec\.json/);
  assert.equal(readJson(dir, "spec.json").features[0].spec_approved, true, "el estado sí quedó guardado");
});
