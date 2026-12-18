import { readFileSync, writeFileSync, existsSync } from "node:fs";
const STATE = ".harness/harness-state.json"; // log crudo por máquina; no se versiona
export const loadState = () => existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { tasks: {}, startedAt: new Date().toISOString() };
export const saveState = (s) => writeFileSync(STATE, JSON.stringify(s, null, 2) + "\n");
