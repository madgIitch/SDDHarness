import test from "node:test";
import assert from "node:assert/strict";
import { matchesPattern } from "../harness/common.mjs";

test("glob: **/ cubre cualquier profundidad (antes solo un nivel)", () => {
  const yes = [[".harness/tests/test_x.py", "**/test_*.py"], ["a/b/c.test.ts", "**/*.test.*"], ["x.test.ts", "**/*.test.*"],
    ["src/a/b.ts", "src/**/*.ts"], ["src/b.ts", "src/**/*.ts"], ["tests/a/b.py", "tests/**"], [".harness/spec.mjs", ".harness/*.mjs"], ["docs/x.md", "docs/"]];
  const no = [["srcx/a.ts", "src/**"], [".harness/hooks/guard.mjs", ".harness/*.mjs"], ["a/b.ts", "*.ts"], ["src/a.tsx", "src/**/*.ts"]];
  for (const [p, g] of yes) assert.ok(matchesPattern(p, g), `${g} debería encajar con ${p}`);
  for (const [p, g] of no) assert.ok(!matchesPattern(p, g), `${g} no debería encajar con ${p}`);
});
