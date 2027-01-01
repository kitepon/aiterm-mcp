import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { resolveAgentBin, runAgentControlCommand } from "../dist/agent-resolver.js";
import { machineSeatDriver } from "../dist/machine-seat.js";
import {
  bindCursorTranscriptSession,
  buildCursorAgentCmd,
  cursorAgentArgv,
  cursorPwshArgv,
  cursorPwshLaunchLine,
  cursorPromptWithLineage,
  createCursorAgentMetadata,
  cursorTranscriptRoot,
  cursorTranscriptText,
  cursorTurnBoundary,
  cursorTurnError,
  cursorWorkspaceId,
  cursorModelArgument,
  cursorEffortNavigation,
  CURSOR_SUBMIT_SEQUENCE,
  latestCursorCompletion,
  observeCursorDone,
  validateCursorModelEffort,
} from "../dist/harnesses/cursor.js";

test("Cursor adapter: Enterをextended keyboard protocolのCSI-u列へ変換する", () => {
  assert.equal(CURSOR_SUBMIT_SEQUENCE, "\x1b[13u");
});

test("Cursor resolver: 曖昧な agent ではなく公式 cursor-agent だけを解決する", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-resolver-"));
  const localBin = path.join(root, ".local", "bin");
  const cursorInstallDir = process.platform === "win32"
    ? path.join(root, "AppData", "Local", "cursor-agent")
    : localBin;
  const cursorAgent = path.join(cursorInstallDir, process.platform === "win32" ? "cursor-agent.cmd" : "cursor-agent");
  const ambiguousAgent = path.join(localBin, process.platform === "win32" ? "agent.cmd" : "agent");
  fs.mkdirSync(localBin, { recursive: true });
  fs.mkdirSync(cursorInstallDir, { recursive: true });
  fs.writeFileSync(cursorAgent, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  fs.writeFileSync(ambiguousAgent, "#!/bin/sh\nexit 7\n", { mode: 0o700 });
  const previous = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    CURSOR_AGENT_BIN: process.env.CURSOR_AGENT_BIN,
  };
  process.env.HOME = root;
  process.env.PATH = localBin;
  if (process.platform === "win32") process.env.LOCALAPPDATA = path.join(root, "AppData", "Local");
  delete process.env.CURSOR_AGENT_BIN;
  try {
    assert.equal(resolveAgentBin("cursor"), cursorAgent);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Cursor adapter: model/effort・無人承認・read-onlyを公式CLI引数へ変換しpluginを要求しない", () => {
  assert.throws(() => validateCursorModelEffort(null, "high"), /When specifying reasoning_effort for Cursor CLI, also specify model/);
  assert.throws(() => validateCursorModelEffort("gpt-5[effort=high]", "high"), /cannot be specified together with reasoning_effort/);
  const meta = {
    kind: "cursor",
    launch_id: "0123456789abcdef0123456789abcdef",
    write_scope: "read-only",
    agent_role: "subagent",
    parent_session_id: "host-root",
    delegation_depth: 1,
    lineage: "host-root>cursor:test",
    delegation_allowed: true,
  };
  const cmd = buildCursorAgentCmd("/opt/Cursor Agent/cursor-agent", "gpt-5.6-sol", "high", "調べて返して", meta);
  assert.match(cmd, /^'\/opt\/Cursor Agent\/cursor-agent'/);
  assert.equal(cursorModelArgument("gpt-5.6-sol", "high"), "gpt-5.6-sol-high");
  assert.match(cmd, /--model 'gpt-5\.6-sol-high'/);
  assert.match(cmd, /--force --approve-mcps --trust/);
  assert.doesNotMatch(cmd, /--plugin-dir/);
  assert.match(cmd, /--mode ask/);
  assert.match(cmd, /AITERM_AGENT_LAUNCH_ID=0123456789abcdef0123456789abcdef/);
  assert.match(cmd, /調べて返して/);
  assert.match(cursorPromptWithLineage(meta, "初手"), /AITERM_AGENT_LAUNCH_ID=0123456789abcdef0123456789abcdef[\s\S]*初手/);

  const normal = buildCursorAgentCmd("cursor-agent", null, null, null, { ...meta, write_scope: undefined });
  assert.match(normal, /--force --approve-mcps --trust/);
  assert.doesNotMatch(normal, /--mode ask/);
});

test("Cursor adapter: WindowsのPowerShell pane用の起動行は値をPowerShellの単引用で渡す", () => {
  const meta = {
    kind: "cursor", launch_id: "0123456789abcdef0123456789abcdef", write_scope: undefined, agent_role: "subagent",
    parent_session_id: "host-root", delegation_depth: 1, lineage: "host-root>cursor:t1", delegation_allowed: true,
  };
  const argv = cursorAgentArgv("C:\\Users\\kite_\\AppData\\Local\\cursor-agent\\cursor-agent.cmd", "gpt-5.6-sol", null, "it's 初手", meta);
  const line = cursorPwshLaunchLine("C:\\work dir\\o'neil", [["AITERM_AGENT_KIND", "cursor"], ["AITERM_SESSION_ID", "t1"]], argv);
  assert.equal(line.split("; & ")[0],
    "Set-Location -LiteralPath 'C:\\work dir\\o''neil'; $env:AITERM_AGENT_KIND='cursor'; $env:AITERM_SESSION_ID='t1'");
  assert.match(line, /; & 'C:\\Users\\kite_\\AppData\\Local\\cursor-agent\\cursor-agent\.cmd' '--model' 'gpt-5\.6-sol' '--force' '--approve-mcps' '--trust' '/);
  assert.match(line, /it''s 初手'$/);
  assert.throws(() => cursorPwshLaunchLine(null, [["BAD NAME", "x"]], argv), /Invalid environment variable name/);
});

test("Cursor adapter: WindowsのPowerShell paneは、shebangのscriptをGit Bashを挟んでpaneの中で走らせる", () => {
  const bash = "C:\\Program Files\\Git\\bin\\bash.exe";
  let asked = 0;
  const shell = () => { asked += 1; return bash; };
  // PowerShellが自分のconsoleで走らせる物は、そのまま渡す（Git Bashを探しもしない）。
  for (const bin of ["C:\\a\\cursor-agent.exe", "C:\\a\\cursor-agent.CMD", "C:\\a\\cursor-agent.bat", "C:\\a\\cursor-agent.com", "C:\\a\\cursor-agent.ps1"]) {
    assert.deepEqual(cursorPwshArgv([bin, "--model", "auto"], shell), [bin, "--model", "auto"]);
  }
  assert.equal(asked, 0);
  // それ以外を `&` で呼ぶと、拡張子の関連付けでpaneの外に開く。拡張子なしも同じ。
  for (const bin of ["C:\\Users\\kite_\\AppData\\Local\\Temp\\fake-cursor-agent.sh", "C:\\Users\\kite_\\.local\\bin\\cursor-agent"]) {
    assert.deepEqual(cursorPwshArgv([bin, "--model", "auto", "--trust"], shell),
      [bash, bin.replaceAll("\\", "/"), "--model", "auto", "--trust"]);
  }
  assert.equal(asked, 2);
  assert.equal(
    cursorPwshLaunchLine(null, [], cursorPwshArgv(["C:\\t\\fake-cursor-agent.sh", "--trust"], shell)),
    "& 'C:\\Program Files\\Git\\bin\\bash.exe' 'C:/t/fake-cursor-agent.sh' '--trust'",
  );
});

test("Cursor adapter: model parameter画面で標準effortの移動量を決める", () => {
  const screen = [
    "GPT-5.6 Luna — Edit Parameters",
    "  Context",
    "  → ● 272K ✓",
    "    ○ 1M",
    "  Reasoning",
    "    ○ None",
    "    ○ Low",
    "    ● Medium ✓",
    "    ○ High",
    "    ○ Extra High",
    "    ○ Max",
    "    ◯ Fast",
  ].join("\n");
  assert.deepEqual(cursorEffortNavigation(screen, "high"), { down: 5, label: "High" });
  assert.deepEqual(cursorEffortNavigation(screen, "xhigh"), { down: 6, label: "Extra High" });
  assert.throws(() => cursorEffortNavigation(screen, "ultra"), /is not supported/);
});

test("Cursor adapter: launch markerで通常Cursor transcriptをbindしturn境界・回答を回収する", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-transcript-"));
  const runtime = path.join(root, "runtime");
  const home = path.join(root, "home");
  fs.mkdirSync(runtime, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const previous = { HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  process.env.HOME = home;
  process.env.XDG_RUNTIME_DIR = runtime;
  const session = `cursor_${Date.now().toString(36)}`;
  const conversation = "71171692-0813-4002-b05a-0fbfb8433ee3";
  try {
    const meta = createCursorAgentMetadata(session, "/repo with spaces", "pending", "read-only", {
      agentRole: "subagent",
      parentSessionId: "host-root",
      delegationDepth: 1,
      lineage: `host-root>cursor:${session}`,
      delegationAllowed: true,
    });
    assert.equal(meta.hook_route, "shared_cursor_home");
    assert.equal(meta.completion_route, "cursor_transcript");
    assert.equal(meta.cursor_home, path.join(home, ".cursor"));
    assert.equal(cursorWorkspaceId("/repo with spaces"), "repo-with-spaces");

    const transcript = path.join(cursorTranscriptRoot(meta), conversation, `${conversation}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    const first = "Cursor Agent CLIからの回答";
    fs.writeFileSync(transcript, [
      JSON.stringify({ role: "user", message: { content: [{ type: "text", text: `AITERM_AGENT_LAUNCH_ID=${meta.launch_id}\n質問` }] } }),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: first }, { type: "tool_use", name: "read" }] } }),
      JSON.stringify({ type: "turn_ended", status: "success" }),
      "",
    ].join("\n"));

    const initial = await observeCursorDone(meta, 0, 0, () => "");
    assert.equal(initial.outcome, "done");
    assert.equal(initial.vendor_session_id, conversation);
    assert.equal(initial.turn_id, "cursor:1");

    assert.equal(bindCursorTranscriptSession(meta), transcript);
    assert.equal(meta.vendor_session_id, conversation);
    const latest = latestCursorCompletion(meta, (file) => fs.readFileSync(file, "utf8").split("\n"));
    assert.equal(latest.vendor_session_id, conversation);
    assert.equal(
      cursorTranscriptText(meta, (file) => fs.readFileSync(file, "utf8").split("\n"), () => { throw new Error("unavailable"); }),
      first,
    );

    const boundary = cursorTurnBoundary(meta);
    assert.equal(boundary, 1);
    const second = "follow-upの回答";
    // 実CLIはfollow-up開始時に直前の末尾turn_endedを除去してから次turnを追記する。
    const prior = fs.readFileSync(transcript, "utf8").trimEnd().split("\n");
    prior.pop();
    fs.writeFileSync(transcript, [...prior,
      JSON.stringify({ role: "user", message: { content: [{ type: "text", text: "続けて" }] } }),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: second }] } }),
      JSON.stringify({ type: "turn_ended", status: "success" }),
      "",
    ].join("\n"));
    const followup = await observeCursorDone(meta, 0, boundary, () => "");
    assert.equal(followup.outcome, "done");
    // 次の送信を送信前hookが拒否するとuser turnは増えず、完了も来ない。拒否の表示をerrorとして返す。
    const blocked = await observeCursorDone(meta, 0, boundary + 1,
      () => "  → Plan, search, build anything\n\n  Hook blocked with message: spotter: Error: hook stdin is not valid JSON\n");
    assert.equal(blocked.outcome, "error");
    assert.equal(blocked.error, "USER_HOOK_BLOCKED: spotter: Error: hook stdin is not valid JSON");
    // 利用上限の知らせも、同じ1回の画面から読む。
    const limited = await observeCursorDone(meta, 0, boundary + 1, () => "  Error: You've hit your usage limit\n");
    assert.equal(limited.outcome, "rate_limited");
    // 完了を待つ間、画面を読む（tmuxを起動する）のは見回りのたびではない。最初の周回で1回、あとは1秒おき。
    let reads = 0;
    const waiting = await observeCursorDone(meta, 1, boundary + 1, () => { reads++; return ""; });
    assert.equal(waiting.outcome, "timeout");
    assert.ok(reads >= 1 && reads <= 2, `画面を${reads}回読んだ`);
    assert.equal(followup.turn_id, "cursor:2");
    assert.equal(
      cursorTranscriptText(meta, (file) => fs.readFileSync(file, "utf8").split("\n"), () => { throw new Error("unavailable"); }),
      second,
    );

    // 道具を呼ぶ前の文は作業途中の報告。回答は最後の道具呼び出しより後の文だけにする。
    const third = fs.readFileSync(transcript, "utf8").trimEnd().split("\n");
    third.pop();
    fs.writeFileSync(transcript, [...third,
      JSON.stringify({ role: "user", message: { content: [{ type: "text", text: "調べて" }] } }),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "調べるね" }, { type: "tool_use", name: "Shell" }] } }),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "tool_use", name: "Shell" }] } }),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "途中経過" }, { type: "tool_use", name: "Read" }] } }),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "結論" }] } }),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "補足" }] } }),
      JSON.stringify({ type: "turn_ended", status: "success" }),
      "",
    ].join("\n"));
    assert.equal(
      cursorTranscriptText(meta, (file) => fs.readFileSync(file, "utf8").split("\n"), () => { throw new Error("unavailable"); }),
      "結論\n補足",
    );

    // 本文を1つも書かずに終えたturnは「回答が空」（空文字列）。回答の場所が分からないturnはnull。
    const readText = () => cursorTranscriptText(meta, (file) => fs.readFileSync(file, "utf8").split("\n"), () => { throw new Error("unavailable"); });
    const nextTurn = (...rows) => {
      const prior = fs.readFileSync(transcript, "utf8").trimEnd().split("\n");
      prior.pop();
      fs.writeFileSync(transcript, [...prior,
        JSON.stringify({ role: "user", message: { content: [{ type: "text", text: "次の依頼" }] } }),
        ...rows.map((content) => JSON.stringify({ role: "assistant", message: { content } })),
        JSON.stringify({ type: "turn_ended", status: "success" }),
        "",
      ].join("\n"));
    };
    nextTurn([{ type: "tool_use", name: "Shell" }]);
    assert.equal(readText(), "");
    nextTurn([{ type: "text", text: "  \n" }]);
    assert.equal(readText(), "");
    // 知らない種類のpartがあるturnは、本文がそこへ移ったのかもしれない。
    nextTurn([{ type: "tool_use", name: "Shell" }], [{ type: "output_text", text: "読めない回答" }]);
    assert.equal(readText(), null);
    // assistant行が無いturn。
    nextTurn();
    assert.equal(readText(), null);
    // 知らないpartがあっても、本文があればそれを返す（今までどおり）。
    nextTurn([{ type: "thinking", thinking: "…" }, { type: "text", text: "本文あり" }]);
    assert.equal(readText(), "本文あり");
    assert.equal(fs.existsSync(path.join(runtime, `aiterm-mcp-${typeof process.getuid === "function" ? process.getuid() : 0}`, "agents", `${session}.${meta.launch_id}.cursor-plugin`)), false);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Cursorは、turnが誤りで終わると、turn_endedへ status "error" と文を書く。完了（done）で返すと、失敗が空の回答に見える（ADR 0106）。
// 文は実記録（2026-08-24〜09-28、macbook・rabbit）にあった形。
test("Cursor adapter: 誤りで終わったturnは完了ではなくerror・利用上限はrate_limitedで返し、席で止めたturnは今までどおり完了で返す", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-error-"));
  const runtime = path.join(root, "runtime");
  const home = path.join(root, "home");
  fs.mkdirSync(runtime, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const previous = { HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  process.env.HOME = home;
  process.env.XDG_RUNTIME_DIR = runtime;
  const session = `cursor_err_${Date.now().toString(36)}`;
  const conversation = "71171692-0813-4002-b05a-0fbfb8433ee4";
  try {
    const meta = createCursorAgentMetadata(session, "/repo", "pending", null, {
      agentRole: "subagent", parentSessionId: "host-root", delegationDepth: 1, lineage: `host-root>cursor:${session}`, delegationAllowed: true,
    });
    const transcript = path.join(cursorTranscriptRoot(meta), conversation, `${conversation}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    const user = (text) => JSON.stringify({ role: "user", message: { content: [{ type: "text", text }] } });
    const head = [user(`AITERM_AGENT_LAUNCH_ID=${meta.launch_id}\n最初の依頼`),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "最初の答え" }] } })];
    /** 最初のturn（普通の終わり）の後に、2つ目のturnを、渡した終わり方で書く。 */
    const second = (ended, rows = []) => fs.writeFileSync(transcript, [...head, user("次の依頼"), ...rows, JSON.stringify(ended), ""].join("\n"));
    const lines = (file) => fs.readFileSync(file, "utf8").split("\n");

    fs.writeFileSync(transcript, [...head, JSON.stringify({ type: "turn_ended", status: "success" }), ""].join("\n"));
    assert.equal((await observeCursorDone(meta, 0, 0, () => "")).outcome, "done");
    assert.equal(bindCursorTranscriptSession(meta), transcript);

    // サービスの誤り。
    second({ type: "turn_ended", status: "error", error: "[unavailable] Error" },
      [JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "調べるね" }, { type: "tool_use", name: "Shell" }] } })]);
    const failed = await observeCursorDone(meta, 0, 1, () => "");
    assert.equal(failed.outcome, "error");
    assert.equal(failed.error, "[unavailable] Error");
    assert.equal(failed.error_kind, "unavailable");
    assert.equal(failed.turn_id, "cursor:2");
    assert.equal(failed.rate_limit, null);
    assert.equal(latestCursorCompletion(meta, lines).done_status, "turn_error", "記録の上ではturnは終わっている（次の文は新しいturnで送れる）");

    second({ type: "turn_ended", status: "error", error: "[resource_exhausted] Error" });
    const exhausted = await observeCursorDone(meta, 0, 1, () => "");
    assert.deepEqual([exhausted.outcome, exhausted.error_kind], ["error", "resource_exhausted"]);
    assert.equal(exhausted.quota_exhaustion, undefined);

    // 利用上限。画面から読めた時と同じ返りに揃える。
    const limit = "You've hit your usage limit You've saved $766 on API model usage this month with Ultra. Switch to a different model or set a Spend Limit to continue with Sonnet. Your usage limits will reset when your monthly cycle ends on 10/17/2026.";
    second({ type: "turn_ended", status: "error", error: limit });
    const limited = await observeCursorDone(meta, 0, 1, () => "");
    assert.equal(limited.outcome, "rate_limited");
    assert.equal(limited.rate_limit, limit);
    assert.equal(limited.error, null);
    assert.deepEqual(limited.quota_exhaustion, { source: "cursor_transcript" });
    assert.deepEqual(limited.failure.boundary, { event_cursor: 1, operation_id: null, turn_id: "cursor:2" });
    const stale = await observeCursorDone(meta, 0, 0, () => "");
    assert.equal(stale.outcome, "rate_limited");
    assert.equal(stale.quota_exhaustion, undefined);
    second({ type: "turn_ended", status: "error", error: "Other Models usage limit reached\nSwitched to grok-4.6 after reaching Other Models usage limit." });
    const switched = await observeCursorDone(meta, 0, 1, () => "");
    assert.equal(switched.outcome, "rate_limited");
    assert.deepEqual(switched.quota_exhaustion, { source: "cursor_transcript", group: "Other Models" });
    assert.equal(switched.reset_at, undefined);
    assert.equal(switched.rate_limit, "Other Models usage limit reached Switched to grok-4.6 after reaching Other Models usage limit.");

    // 席で止めたturnは、今までどおり完了。
    second({ type: "turn_ended", status: "error", error: "User aborted request" },
      [JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "途中まで" }] } })]);
    const aborted = await observeCursorDone(meta, 0, 1, () => "");
    assert.equal(aborted.outcome, "done");
    assert.equal(aborted.error, null);
    assert.equal(latestCursorCompletion(meta, lines).done_status, "turn_done");

    // 誤りで終わった後の、次のturnの普通の終わりは完了。
    fs.writeFileSync(transcript, [...head, user("次の依頼"), user("もう一度"),
      JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "今度は答えた" }] } }),
      JSON.stringify({ type: "turn_ended", status: "success" }), ""].join("\n"));
    const next = await observeCursorDone(meta, 0, 2, () => "");
    assert.deepEqual([next.outcome, next.turn_id, next.error_kind], ["done", "cursor:3", null]);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Cursor adapter: 誤りの文は1行にしてURLを伏せ、長さを切る", () => {
  const ended = (error, status = "error") => ({ type: "turn_ended", status, ...(error === undefined ? {} : { error }) });
  assert.equal(cursorTurnError(ended(undefined, "success")), null);
  assert.equal(cursorTurnError({ role: "assistant" }), null);
  assert.equal(cursorTurnError(ended("User aborted request")), null);
  assert.deepEqual(cursorTurnError(ended("[unavailable]\n  Error")), { message: "[unavailable] Error", kind: "unavailable", limit: false });
  assert.deepEqual(cursorTurnError(ended("request to https://api.example.test/v1/chat?key=abc failed")),
    { message: "request to … failed", kind: null, limit: false });
  assert.equal(cursorTurnError(ended("x".repeat(500))).message.length, 200);
  assert.equal(cursorTurnError(ended(undefined)).message, "The Cursor turn ended in error (the record has no reason text)");
  assert.equal(cursorTurnError(ended("You've hit your usage limit")).limit, true);
});

test("Cursor resolver: after the agent-host switch Cursor's own newest CLI is run, also for a path saved before it", { skip: process.platform === "win32" }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-switch-"));
  const script = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `#!/bin/sh\necho ${text}\n`, { mode: 0o700 }); return file; };
  const versions = path.join(root, ".local", "share", "cursor-agent", "versions");
  const newest = path.join(versions, "2027.01.01-bbbbbbb", "cursor-agent");
  const link = path.join(root, ".local", "bin", "cursor-agent");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const relink = target => { fs.rmSync(link, { force: true }); fs.symlinkSync(target, link); };
  const host = script(path.join(root, ".grok", "downloads", "agent-host-2.0.25-linux-x86_64"), "grok");
  const previous = { HOME: process.env.HOME, PATH: process.env.PATH, CURSOR_AGENT_BIN: process.env.CURSOR_AGENT_BIN };
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    fs.rmSync(root, { recursive: true, force: true });
  });
  process.env.HOME = root;
  process.env.PATH = path.dirname(link);
  delete process.env.CURSOR_AGENT_BIN;

  relink(host);
  assert.equal(resolveAgentBin("cursor"), link, "only agent-host installed: as before");
  script(path.join(versions, "2026.12.29-aaaaaaa", "cursor-agent"), "old");
  script(newest, "own");
  assert.equal(resolveAgentBin("cursor"), newest);
  assert.equal(fs.readlinkSync(link), host, "the user's link is left alone");
  const status = await runAgentControlCommand(link, ["status"], { kind: "cursor", cwd: root, timeout: 10_000, maxBuffer: 1024 });
  assert.equal(status.stdout.trim(), "own");
  assert.ok(machineSeatDriver({ kind: "cursor", cursor_harness: "cursor-machine" }).launchArgv(link, null, null, null, createCursorAgentMetadata("switched_seat", root, "none", undefined, { agentRole: "subagent", parentSessionId: "host-root", delegationDepth: 1, lineage: "host-root>cursor:switched_seat", delegationAllowed: false })).includes(newest));
  relink(newest);
  assert.equal(resolveAgentBin("cursor"), link, "not switched: the command as before");
  process.env.CURSOR_AGENT_BIN = host;
  assert.equal(resolveAgentBin("cursor"), host, "CURSOR_AGENT_BIN wins");
});
