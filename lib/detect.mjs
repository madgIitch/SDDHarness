// Detección del stack → gates.config.json. Prefiere los scripts del propio repo a comandos genéricos.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function packageManager(root, pkg) {
  const declared = String(pkg.packageManager ?? "").split("@")[0];
  if (declared) return declared;
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lockb")) || existsSync(join(root, "bun.lock"))) return "bun";
  return "npm";
}
const PM = {
  npm: { run: "npm run", test: "npm test", exec: "npx" },
  pnpm: { run: "corepack pnpm run", test: "corepack pnpm test", exec: "corepack pnpm exec" },
  yarn: { run: "corepack yarn run", test: "corepack yarn test", exec: "corepack yarn exec" },
  bun: { run: "bun run", test: "bun run test", exec: "bunx" },
};

export function detectGates(root) {
  const scope = { name: "diff-scope", blocking: true };
  const tasks = { name: "tasks-complete", blocking: true };
  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const pm = PM[packageManager(root, pkg)] ?? PM.npm;
    const scripts = pkg.scripts ?? {};
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const gates = [];
    if (scripts.typecheck) gates.push({ name: "typecheck", cmd: `${pm.run} typecheck`, blocking: true });
    else if (existsSync(join(root, "tsconfig.json"))) gates.push({ name: "typecheck", cmd: `${pm.exec} tsc --noEmit`, blocking: true });
    if (scripts.lint) gates.push({ name: "lint", cmd: `${pm.run} lint`, blocking: true });
    else if (deps.eslint) gates.push({ name: "lint", cmd: `${pm.exec} eslint . --max-warnings 0`, blocking: true });
    gates.push(scripts.test
      ? { name: "test", cmd: pm.test, blocking: true }
      : { name: "test", cmd: "echo 'TODO: define un script \"test\" en package.json' && exit 1", blocking: true });
    gates.push(scope, tasks);
    let testFileCmd;
    if (deps.vitest || /vitest/.test(scripts.test ?? "")) testFileCmd = `${pm.exec} vitest run {files}`;
    else if (deps.jest || /jest/.test(scripts.test ?? "")) testFileCmd = `${pm.exec} jest {files}`;
    else if (deps.mocha || /mocha/.test(scripts.test ?? "")) testFileCmd = `${pm.exec} mocha {files}`;
    else if (/node\s+--test/.test(scripts.test ?? "")) testFileCmd = "node --test {files}";
    return { stack: "node/ts", config: { gates, ...(testFileCmd ? { testFileCmd } : {}) } };
  }
  if (existsSync(join(root, "supabase/functions"))) {
    return { stack: "supabase/deno", config: { gates: [
      { name: "deno-check", cmd: "deno check supabase/functions/**/*.ts", blocking: true },
      { name: "lint", cmd: "deno lint", blocking: true },
      { name: "test", cmd: "deno test -A", blocking: true }, scope, tasks], testFileCmd: "deno test -A {files}" } };
  }
  if (existsSync(join(root, "pyproject.toml")) || existsSync(join(root, "requirements.txt"))) {
    return { stack: "python", config: { gates: [
      { name: "lint", cmd: "ruff check .", blocking: true },
      { name: "types", cmd: "mypy .", blocking: false },
      { name: "test", cmd: "pytest -q", blocking: true }, scope, tasks], testFileCmd: "pytest -q {files}" } };
  }
  if (existsSync(join(root, "go.mod"))) {
    return { stack: "go", config: { gates: [
      { name: "vet", cmd: "go vet ./...", blocking: true },
      { name: "build", cmd: "go build ./...", blocking: true },
      { name: "test", cmd: "go test ./...", blocking: true }, scope, tasks] } };
  }
  if (existsSync(join(root, "Cargo.toml"))) {
    return { stack: "rust", config: { gates: [
      { name: "clippy", cmd: "cargo clippy -- -D warnings", blocking: true },
      { name: "build", cmd: "cargo build", blocking: true },
      { name: "test", cmd: "cargo test", blocking: true }, scope, tasks] } };
  }
  return { stack: "desconocido", config: { gates: [{ name: "test", cmd: "echo 'TODO: define un comando de tests' && exit 1", blocking: true }, scope, tasks] } };
}
