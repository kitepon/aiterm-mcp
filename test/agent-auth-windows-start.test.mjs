import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// Windows: agent_auth starts the sign-in command as the pane's process. Typed input loses characters while MSYS2 bash starts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const windows = { skip: process.platform !== "win32" || spawnSync("psmux", ["-V"]).status !== 0 ? "Windows psmux only" : false };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "aws-"));
const core = await import("../dist/core.js");
const sessions = [];
after(() => {
  for (const name of sessions) { try { core.closeSession(name); } catch { /* gone */ } }
  fs.rmSync(root, { recursive: true, force: true });
});

test("Windows: the sign-in command is started without going through the pane's input, with the screen size and env_vars kept", windows, async () => {
  const state = path.join(root, "state").replaceAll("\\", "/");
  const bin = path.join(root, "cursor-agent");
  fs.writeFileSync(bin, `#!/bin/bash
if [ "$1" = status ]; then
  if [ -f "${state}" ]; then echo "Logged in as x@example.com"; exit 0; fi
  echo "Not logged in"; exit 1
fi
printf 'mark=%s\\nPaste the code: ' "$AWS_TEST_MARK"
IFS= read -r code || exit 1
if [ "$code" = good ]; then touch "${state}"; exit 0; fi
printf '\\nerror: bad code\\n'
exit 3
`);
  process.env.CURSOR_AGENT_BIN = bin;
  process.env.AWS_TEST_MARK = "kept";
  const start = async () => {
    let out = await core.authenticateAgent("cursor", { action: "start", cwd: root, env_vars: ["AWS_TEST_MARK"] });
    sessions.push(out.session_id);
    for (let i = 0; i < 100 && !/Paste the code:/.test(out.terminal?.screen ?? ""); i++) {
      await new Promise(done => setTimeout(done, 100));
      out = await core.authenticateAgent("cursor", { action: "status", session_id: out.session_id });
    }
    return out;
  };
  const input = (id, text) => core.authenticateAgent("cursor", { action: "input", session_id: id, text, submit: true });

  const first = await start();
  assert.match(first.terminal.screen, /mark=kept/, first.terminal.screen);
  // A typed command stays on the screen as the shell echoes it; a started one never appears.
  assert.doesNotMatch(first.terminal.screen, /exec env/);
  assert.deepEqual([first.terminal.cols, first.terminal.rows], [120, 40]);
  const failed = await input(first.session_id, "wrong");
  assert.equal(failed.status, "failed");
  assert.match(failed.terminal.screen, /error: bad code/);

  const second = await start();
  assert.equal((await input(second.session_id, "good")).status, "authenticated");
});
