import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { writeMachineStateFile } from "../dist/machine-state-file.js";

// On Windows a plain rename over a file another process holds open is EPERM, which killed the machine host mid-publish.
test("the state file is replaced while another process holds it open for reading", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "machine-state-"));
  const file = path.join(dir, "state.json");
  writeMachineStateFile(file, { state: "starting" }, dir);
  const reader = spawn(process.execPath, ["-e", 'const fs=require("fs");const fd=fs.openSync(process.argv[1],"r");process.stdout.write("open");setTimeout(()=>fs.closeSync(fd),500)', file], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise(resolve => reader.on("exit", resolve));
  try {
    await new Promise(resolve => reader.stdout.once("data", resolve));
    writeMachineStateFile(file, { state: "idle" }, dir);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { state: "idle" });
  } finally { await exited; fs.rmSync(dir, { recursive: true, force: true }); }
});
