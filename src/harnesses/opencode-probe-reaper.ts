// Runs one disposable CLI and ends its whole process tree when stdin ends. The caller ends stdin when it is done, and the OS
// does so when the caller dies (docs/architecture/opencode-machine-adapter.md, "Disposable session states").
import { spawn, spawnSync } from "node:child_process";
import { processSubtree, readRuntimeProcesses } from "../process-runtime.js";

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { windowsHide: true, stdio: ["pipe", "inherit", "inherit"] });
let ended = false;
// While the child lives its descendants are still found under it (`opencode serve` has a process group of its own).
const end = () => {
  if (ended || child.exitCode !== null) return;
  ended = true;
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" });
  else for (const row of processSubtree(readRuntimeProcesses(), child.pid!)) {
    try { process.kill(row.pid, "SIGKILL"); } catch { /* already gone */ }
  }
};
child.on("error", error => { process.stderr.write(`${error.message}\n`); process.exit(127); });
child.on("exit", code => process.exit(code ?? 1));
child.stdin.on("error", () => { /* the child closed its end */ });
process.stdin.on("end", end).on("error", end);
process.stdin.pipe(child.stdin, { end: false });
