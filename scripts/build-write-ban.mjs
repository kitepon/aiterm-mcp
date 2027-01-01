#!/usr/bin/env node
// Builds the fork write-ban helpers (ADR 0140): static Linux ones from native/write-ban/aiterm-write-ban.c and the
// Windows one from native/write-ban/aiterm-write-ban-win.c, plus the Windows birth-identity and private-DACL helpers from
// native/process-start/aiterm-process-start-win.c.
// Toolchain: zig 0.15.2 from PyPI (`pip install ziglang==0.15.2`), so the bytes are reproducible on any machine.
// `--check` rebuilds into a temp dir and fails when the committed binaries differ from the source.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const src = path.join(root, "native/write-ban/aiterm-write-ban.c");
const check = process.argv.includes("--check");
const out = check ? fs.mkdtempSync(path.join(os.tmpdir(), "write-ban-")) : path.join(root, "native");
const python = process.env.ZIGLANG_PYTHON ?? "python3";
let differs = false;
const win = path.join(root, "native/write-ban/aiterm-write-ban-win.c");
const birth = path.join(root, "native/process-start/aiterm-process-start-win.c");
for (const [target, dir, name, source, extra] of [
  ["x86_64-linux-musl", "write-ban/linux-x64", "aiterm-write-ban", src, ["-static"]],
  ["aarch64-linux-musl", "write-ban/linux-arm64", "aiterm-write-ban", src, ["-static"]],
  ["x86_64-windows-gnu", "write-ban/win32-x64", "aiterm-write-ban.exe", win, ["-ladvapi32", "-lshell32"]],
  ["x86_64-windows-gnu", "process-start/win32-x64", "aiterm-process-start.exe", birth, ["-lkernel32", "-ladvapi32"]],
  ["aarch64-windows-gnu", "process-start/win32-arm64", "aiterm-process-start.exe", birth, ["-lkernel32", "-ladvapi32"]],
]) {
  const file = path.join(out, dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = spawnSync(python, ["-m", "ziglang", "cc", "-target", target, "-Os", "-s", "-Wall", "-Wextra", "-Werror", "-o", file, source, ...extra], { stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
  fs.chmodSync(file, 0o755);
  if (check && !fs.readFileSync(file).equals(fs.readFileSync(path.join(root, "native", dir, name)))) {
    console.error(`${dir}/${name} differs from its source`);
    differs = true;
  }
}
if (check) fs.rmSync(out, { recursive: true, force: true });
process.exit(differs ? 1 : 0);
