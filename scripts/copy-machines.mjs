// tsc does not emit JSON: copy the state machines that the running code loads into dist/.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "src");

for (const name of readdirSync(srcDir, { recursive: true, encoding: "utf8" })) {
  if (!name.endsWith(".machine.json")) continue;
  const target = join(root, "dist", name);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(join(srcDir, name), target);
}
