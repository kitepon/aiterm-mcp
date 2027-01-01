import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  claudeInterimWords,
  codexInterimWords,
  cursorInterimWords,
  grokInterimWords,
  interimRequestFromMeta,
} from "../dist/interim-words.js";

const jsonl = (...records) => records.map((record) => JSON.stringify(record));

test("合間の言葉: BellTeamの印がある_metaだけを受け付ける", () => {
  assert.deepEqual(interimRequestFromMeta({ "aiterm/caller": "BellTeam" }), { after: 0 });
  assert.deepEqual(interimRequestFromMeta({ "aiterm/caller": "BellTeam", "aiterm/interim_after": 3 }), { after: 3 });
  assert.deepEqual(interimRequestFromMeta({ "aiterm/caller": "BellTeam", "aiterm/interim_after": -1 }), { after: 0 });
  assert.equal(interimRequestFromMeta({ "aiterm/caller": "bellteam" }), null);
  assert.equal(interimRequestFromMeta({ "aiterm/caller": "Other" }), null);
  assert.equal(interimRequestFromMeta({ "aiterm/interim_after": 3 }), null);
  assert.equal(interimRequestFromMeta(undefined), null);
});

test("合間の言葉: Claudeは道具の前の言葉とAPIエラーの知らせを拾い、思考と最後の回答を除く", () => {
  const lines = jsonl(
    { type: "user", message: { role: "user", content: "調べて" } },
    { type: "assistant", timestamp: "2026-09-28T01:00:00.000Z", message: { stop_reason: "tool_use", content: [{ type: "thinking", thinking: "迷い" }] } },
    { type: "assistant", timestamp: "2026-09-28T01:00:01.000Z", message: { stop_reason: "tool_use", content: [{ type: "text", text: "ちょっと調べてみる" }] } },
    { type: "assistant", timestamp: "2026-09-28T01:00:02.000Z", message: { stop_reason: "tool_use", content: [{ type: "tool_use", name: "Bash" }] } },
    { type: "assistant", isSidechain: true, message: { stop_reason: "tool_use", content: [{ type: "text", text: "子の言葉" }] } },
    { type: "assistant", timestamp: "2026-09-28T01:00:03.000Z", isApiErrorMessage: true, message: { stop_reason: "stop_sequence", content: [{ type: "text", text: "You've hit your session limit" }] } },
    { type: "assistant", timestamp: "2026-09-28T01:00:04.000Z", message: { stop_reason: "end_turn", content: [{ type: "text", text: "最後の回答" }] } },
  );
  assert.deepEqual(claudeInterimWords([...lines, "{\"type\":\"assist"]), [
    { text: "ちょっと調べてみる", kind: "interim", at: "2026-09-28T01:00:01.000Z", turn_id: null },
    { text: "You've hit your session limit", kind: "error", at: "2026-09-28T01:00:03.000Z", turn_id: null },
  ]);
});

test("合間の言葉: Codexはphase=commentaryとturnを終えたエラーを拾う", () => {
  const message = (phase, text) => ({
    timestamp: "2026-09-28T02:00:00.000Z",
    type: "response_item",
    payload: { type: "message", role: "assistant", phase, content: [{ type: "output_text", text }],
      internal_chat_message_metadata_passthrough: { turn_id: "turn-1" } },
  });
  const lines = jsonl(
    { type: "response_item", payload: { type: "reasoning", summary: [] } },
    message("commentary", "見てくる"),
    message("final_answer", "結論"),
    { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-1", last_agent_message: "結論" } },
    { timestamp: "2026-09-28T02:00:05.000Z", type: "event_msg", payload: { type: "task_complete", turn_id: "turn-2",
      last_agent_message: null, error: { message: "You've hit your usage limit.", codex_error_info: "usage_limit_exceeded" } } },
    { timestamp: "2026-09-28T02:00:09.000Z", type: "event_msg", payload: { type: "task_complete", turn_id: "turn-3",
      last_agent_message: null, error: { message: "unexpected status 401 Unauthorized: token expired, url: http://127.0.0.1:1/v1/responses",
        codex_error_info: { http_connection_failed: { http_status_code: 401 } } } } },
  );
  assert.deepEqual(codexInterimWords(lines), [
    { text: "見てくる", kind: "interim", at: "2026-09-28T02:00:00.000Z", turn_id: "turn-1" },
    { text: "You've hit your usage limit.", kind: "error", at: "2026-09-28T02:00:05.000Z", turn_id: "turn-2" },
    // 利用上限のほかの誤りは、応答の本文とURLを落とした1行にする。
    { text: "unexpected status 401 Unauthorized", kind: "error", at: "2026-09-28T02:00:09.000Z", turn_id: "turn-3" },
  ]);
});

test("合間の言葉: Grokは境界より後のturnで、道具を呼んだassistantの言葉だけを拾う", () => {
  const lines = jsonl(
    { type: "user", content: "前の依頼" },
    { type: "assistant", content: "前のturnの言葉", tool_calls: [{ id: "a" }] },
    { type: "assistant", content: "前の回答" },
    { type: "user", content: "今の依頼" },
    { type: "user", content: "<system-reminder>", synthetic_reason: "system_reminder" },
    { type: "reasoning", encrypted_content: "x" },
    { type: "assistant", content: "一つ目を動かす", tool_calls: [{ id: "b" }] },
    { type: "tool_result", content: "ok" },
    { type: "assistant", content: "", tool_calls: [{ id: "c" }] },
    { type: "assistant", content: "終わった" },
  );
  assert.deepEqual(grokInterimWords(lines, 1).map((word) => word.text), ["一つ目を動かす"]);
  assert.deepEqual(grokInterimWords(lines, 0).map((word) => word.text), ["前のturnの言葉", "一つ目を動かす"]);
});

test("合間の言葉: Cursorは道具が続いた言葉だけを拾い、行き先が決まる前の言葉は待つ", () => {
  const assistant = (...content) => ({ role: "assistant", message: { content } });
  const text = (value) => ({ type: "text", text: value });
  const tool = { type: "tool_use", name: "Shell" };
  const lines = jsonl(
    { role: "user", message: { content: [text("前の依頼")] } },
    assistant(text("前の回答")),
    { type: "turn_ended", status: "success" },
    { role: "user", message: { content: [text("調べて")] } },
    assistant(text("調べるね"), tool),
    assistant(text("途中経過")),
    assistant(tool),
    assistant(text("まだ分からない")),
  );
  assert.deepEqual(cursorInterimWords(lines, 1).map((word) => word.text), ["調べるね", "途中経過"]);
  assert.deepEqual(cursorInterimWords([...lines, JSON.stringify({ type: "turn_ended", status: "success" })], 1)
    .map((word) => word.text), ["調べるね", "途中経過"]);
});

test("合間の言葉: pty_observeは_metaのBellTeamの印がある時だけ、dispatch後のturnの言葉を結果の_metaで返す", async () => {
  const root = fs.mkdtempSync(path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "aiterm-interim-"));
  const env = {
    ...process.env,
    TMPDIR: root,
    XDG_RUNTIME_DIR: path.join(root, "runtime"),
    LOCALAPPDATA: path.join(root, "localappdata"),
    CLAUDE_CONFIG_DIR: path.join(root, "claude"),
  };
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true });
  const cwd = path.join(root, "work");
  fs.mkdirSync(cwd);
  const session = "interim_claude";
  const moduleUrl = (file) => JSON.stringify(pathToFileURL(path.resolve("dist", file)).href);
  // agent sessionの記録だけを用意する。paneは要らない（言葉は記録から読む）。
  const prepared = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const { createClaudeAgentMetadata, claudeSessionTranscriptPath } = await import(${moduleUrl("harnesses/claude.js")});
    const { recordInterimBoundary, interimFromToken } = await import(${moduleUrl("interim-words.js")});
    const fs = await import("node:fs");
    const path = await import("node:path");
    const meta = createClaudeAgentMetadata(${JSON.stringify(session)}, ${JSON.stringify(cwd)}, "none", null, null,
      { agentRole: "subagent", parentSessionId: "host-root", delegationDepth: 1, lineage: "host-root>claude:${session}", delegationAllowed: true }, null, null);
    const file = claudeSessionTranscriptPath(meta);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // A machine seat with the same record, for stream_read.
    const machine = { ...createClaudeAgentMetadata(${JSON.stringify(session + "_machine")}, ${JSON.stringify(cwd)}, "none", null, null,
      { agentRole: "subagent", parentSessionId: "host-root", delegationDepth: 1, lineage: "host-root>claude:machine", delegationAllowed: true }, null, null), claude_harness: "claude-machine" };
    const { writeAgentMetadata } = await import(${moduleUrl("agent-shared.js")});
    writeAgentMetadata(machine);
    const machineFile = claudeSessionTranscriptPath(machine);
    fs.mkdirSync(path.dirname(machineFile), { recursive: true });
    fs.writeFileSync(machineFile, "");
    recordInterimBoundary(machine, 7, null);
    fs.appendFileSync(machineFile, JSON.stringify({ type: "assistant", message: { stop_reason: "tool_use", content: [{ type: "text", text: "machine の言葉" }] } }) + "\\n");
    const line = (text, stop) => JSON.stringify({ type: "assistant", timestamp: "2026-09-28T03:00:00.000Z",
      message: { stop_reason: stop, content: [{ type: "text", text }] } }) + "\\n";
    fs.writeFileSync(file, line("前のturnの言葉", "tool_use") + line("前の回答", "end_turn"));
    recordInterimBoundary(meta, 7, null);
    fs.appendFileSync(file, line("一つ目", "tool_use"));
    // 差し込みの返りや席の今の番が渡す位置（ADR 0122）。ここでは「一つ目」の後ろ。
    console.log(interimFromToken({ event_cursor: 99, unit: "byte", boundary: fs.statSync(file).size }));
    fs.appendFileSync(file, line("二つ目", "tool_use") + line("回答", "end_turn"));
  `], { env, encoding: "utf8" });
  assert.equal(prepared.status, 0, prepared.stderr);
  const from = prepared.stdout.trim();

  // Every program the server starts is written down.
  const spawnLog = path.join(root, "spawns");
  const preload = path.join(root, "spawns.mjs");
  fs.writeFileSync(preload, `import cp from "node:child_process"; import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
  const real = cp[name];
  cp[name] = function (...args) { fs.appendFileSync(${JSON.stringify(spawnLog)}, String(args[0]) + "\\n"); return real.apply(this, args); };
}
syncBuiltinESMExports();`);
  const client = new Client({ name: "interim-test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", pathToFileURL(preload).href, path.resolve("dist/index.js")], env, stderr: "pipe" }));
    const tools = await client.listTools();
    // No steer word is published: pty_read's argument is input_ref since 0.70.107 (steer_id, Kiro's a445a contract, is gone).
    const readSchema = tools.tools.find(tool => tool.name === "pty_read").inputSchema.properties;
    assert.ok(readSchema.input_ref && !readSchema.steer_id, "pty_read takes input_ref only");
    // 0.70.108: `interim_from` (a position token) is a published field of pty_list's turn row (a generic fact, a532b2 stage 3); nothing else about interim words is.
    const published = JSON.stringify(tools.tools).replaceAll("interim_from", "");
    assert.ok(!/BellTeam|interim|aiterm\/caller|aiterm\/steer|seat_turns|steer_id/i.test(published), "説明にも引数にも出さない");

    const plain = await client.callTool({ name: "pty_observe", arguments: { session_id: session } });
    assert.equal(plain._meta, undefined);
    const other = await client.callTool({ name: "pty_observe", arguments: { session_id: session }, _meta: { "aiterm/caller": "Other" } });
    assert.equal(other._meta, undefined);
    const ignoredArgument = await client.callTool({ name: "pty_observe", arguments: { session_id: session, "aiterm/caller": "BellTeam" } });
    assert.equal(ignoredArgument._meta, undefined);

    const first = await client.callTool({ name: "pty_observe", arguments: { session_id: session }, _meta: { "aiterm/caller": "BellTeam" } });
    const { observed_at: _a, ...firstObservation } = first.structuredContent;
    const { observed_at: _b, ...plainObservation } = plain.structuredContent;
    assert.deepEqual(firstObservation, plainObservation);
    const words = first._meta["aiterm/interim_words"];
    assert.equal(words.error, undefined);
    assert.equal(words.schema, "aiterm.interim-words.v1");
    assert.equal(words.session_id, session);
    assert.equal(words.harness, "claude-code");
    assert.equal(words.event_cursor, 7);
    assert.equal(words.last_seq, 2);
    assert.deepEqual(words.words.map((word) => [word.seq, word.text]), [[1, "一つ目"], [2, "二つ目"]]);

    const next = await client.callTool({ name: "pty_observe", arguments: { session_id: session },
      _meta: { "aiterm/caller": "BellTeam", "aiterm/interim_after": 1 } });
    assert.deepEqual(next._meta["aiterm/interim_words"].words.map((word) => word.text), ["二つ目"]);

    const missing = await client.callTool({ name: "pty_observe", arguments: { session_id: "interim_none" }, _meta: { "aiterm/caller": "BellTeam" } });
    assert.equal(missing._meta, undefined);

    // 読み始める位置を渡すと、最後のdispatchの境界ではなく、その位置より後の言葉を返す（ADR 0122）。
    const positioned = await client.callTool({ name: "pty_observe", arguments: { session_id: session },
      _meta: { "aiterm/caller": "BellTeam", "aiterm/interim_from": from } });
    assert.equal(positioned._meta["aiterm/interim_words"].event_cursor, 99);
    assert.deepEqual(positioned._meta["aiterm/interim_words"].words.map((word) => [word.seq, word.text]), [[1, "二つ目"]]);
    const broken = await client.callTool({ name: "pty_observe", arguments: { session_id: session },
      _meta: { "aiterm/caller": "BellTeam", "aiterm/interim_from": "v9:1:b:2" } });
    assert.match(broken._meta["aiterm/interim_words"].error, /INTERIM_FROM_INVALID/);
    assert.equal(broken._meta["aiterm/interim_words"].words, undefined, "読めない位置の時に、最後のdispatchの言葉を返さない");
    const unmarked = await client.callTool({ name: "pty_observe", arguments: { session_id: session }, _meta: { "aiterm/interim_from": from } });
    assert.equal(unmarked._meta, undefined);

    // A machine seat gets the same words on stream_read, which observes nothing.
    const machine = session + "_machine";
    const observed = await client.callTool({ name: "pty_observe", arguments: { session_id: machine }, _meta: { "aiterm/caller": "BellTeam" } });
    const spawned = () => fs.existsSync(spawnLog) ? fs.readFileSync(spawnLog, "utf8") : "";
    const before = spawned();
    const bare = await client.callTool({ name: "stream_read", arguments: { session_id: machine, max_lines: 1 } });
    const marked = await client.callTool({ name: "stream_read", arguments: { session_id: machine, max_lines: 1 }, _meta: { "aiterm/caller": "BellTeam" } });
    assert.equal(spawned(), before, "stream_read starts no program");
    assert.equal(bare._meta, undefined);
    assert.deepEqual(marked.structuredContent, bare.structuredContent);
    assert.deepEqual(marked._meta["aiterm/interim_words"], observed._meta["aiterm/interim_words"]);
    assert.deepEqual(marked._meta["aiterm/interim_words"].words.map((word) => word.text), ["machine の言葉"]);
    const screen = await client.callTool({ name: "stream_read", arguments: { session_id: session }, _meta: { "aiterm/caller": "BellTeam" } });
    assert.match(screen.content[0].text, /STREAM_UNSUPPORTED/);

    // 席の今の番は、pty_listの結果の_metaに、BellTeamの印がある時だけ載る。この試験の置き場に端末の席は無い。
    if ((process.platform === "win32" ? spawnSync("psmux", ["-V"]) : spawnSync("tmux", ["-V"])).status === 0) {
      const listed = await client.callTool({ name: "pty_list", arguments: {} });
      assert.equal(listed._meta, undefined);
      const marked = await client.callTool({ name: "pty_list", arguments: {}, _meta: { "aiterm/caller": "BellTeam" } });
      // A Claude seat whose native session is gone is listed as vanished (0.70.27) and runs no turn.
      const vanished = marked.structuredContent.sessions.filter(row => row.current_command === "vanished").map(row => row.session_id);
      // The seat_turns meta is gone (a532b2z): the marked call answers like the unmarked one.
      assert.equal(marked._meta, undefined);
      assert.deepEqual(marked.structuredContent.sessions, listed.structuredContent.sessions);
      assert.deepEqual(vanished.filter(id => !marked.structuredContent.sessions.some(row => row.session_id === id)), []);
    }
  } finally {
    await client.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
