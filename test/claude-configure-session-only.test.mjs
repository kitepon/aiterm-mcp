import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

// Claude Code（2.1.293のLinuxと2.1.296のmacOSの実物 2026-10-12）は、`/model <名前>` と `/effort <値>` で選んだ値を
// 端末の ~/.claude/settings.json へ新しい会話の既定として保存する。引数なしの `/model` の選ぶ画面で s を押すと保存しない。
// 画面の文は、その実物から写した。
const base = fs.mkdtempSync(path.join(os.tmpdir(), "acs-"));
process.env.TMPDIR = base;
process.env.XDG_RUNTIME_DIR = base;
const claude = await import("../dist/harnesses/claude.js");
const core = await import("../dist/core.js");
const { readAgentResumeTemplate } = await import("../dist/agent-lifecycle.js");
const resumeTemplate = sid => readAgentResumeTemplate({aiterm_session:sid,launch_id:core.observeSession(sid).launch_id});
core.__testSetAgentTuiReadyStableSamples(1);
after(() => fs.rmSync(base, { recursive: true, force: true }));

const head = [
  "❯ /model",
  "────────────────────────────────────────────────────────────────────────────────",
  "  Select model",
  "  Switch between Claude models. Your pick becomes the default for new",
  "  sessions. For other/previous model names, specify with --model.",
].join("\n");
const foot = "  Enter to set as default · s to use this session only · Esc to cancel";
// Linux 2.1.293、開いた直後。
const opened = `${head}
  ❯ 1.  Default (recommended) ✔  Opus 5.5 · Best for everyday, complex tasks
    2.  Opus 5.5                 For complex work and everyday tasks
    3.  Fable 5.1                For your toughest challenges
    4.  Sonnet 5.5               Most efficient for simpler tasks
  ↓ 5.  Haiku 5.5                Fastest for quick answers
     … +8 models
  ● High effort ←/→ to adjust
${foot}`;
// macOS 2.1.296（全画面の表示）、既定がSonnetの席。
const macOpened = ` ▐▛███▛█   Claude Code v2.1.296
▝▜██████▀  Sonnet 5.5 · Claude Pro
▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔ ◐ medium · /effort ▔
   Select model
   Switch between Claude models. Your pick becomes the default for new
   sessions. For other/previous model names, specify with --model.
   ↑ 2.  Opus 5.5               For complex work and everyday tasks
     3.  Fable 5.1              For your toughest challenges
   ❯ 4.  Sonnet 5.5 ✔           Most efficient for simpler tasks
      … +9 models
   ◐ Medium effort (default) ←/→ to adjust
   Enter to set as default · s to use this session only · Esc to cancel`;
const confirm = `❯ /model
────────────────────────────────────────────────────────────────────────────────
  Switch model?
  Your next response will be slower and use more tokens
  This conversation is cached for the current model. Switching to Opus 5.5
  means the full history gets re-read on your next message.
  ❯ 1. Yes, switch to Opus 5.5
    2. No, go back`;
const composer = `────────────────────────────────────────────────────────────────────────────────
❯
────────────────────────────────────────────────────────────────────────────────
  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents`;

test("選ぶ画面: 行・今の行・今のmodel・effort・「この会話だけ」の有無を読む", () => {
  assert.deepEqual(claude.claudeModelPicker(opened), {
    rows: [
      { index: 1, label: "Default (recommended)", cursor: true, current: true, resolved: "Opus 5.5" },
      { index: 2, label: "Opus 5.5", cursor: false, current: false, resolved: null },
      { index: 3, label: "Fable 5.1", cursor: false, current: false, resolved: null },
      { index: 4, label: "Sonnet 5.5", cursor: false, current: false, resolved: null },
      { index: 5, label: "Haiku 5.5", cursor: false, current: false, resolved: null },
    ],
    effort: "high",
    session_only: true,
  });
  const mac = claude.claudeModelPicker(macOpened);
  assert.deepEqual(mac.rows, [
    { index: 2, label: "Opus 5.5", cursor: false, current: false, resolved: null },
    { index: 3, label: "Fable 5.1", cursor: false, current: false, resolved: null },
    { index: 4, label: "Sonnet 5.5", cursor: true, current: true, resolved: null },
  ]);
  // 2.1.322の別名の形（キロ氏の再現 2026-11-10）。2列目が、その別名が今指す機種。
  const alias = claude.claudeModelPicker(`▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔ ● high · /effort ▔
   Select model
   Switch between Claude models. Your pick becomes the default for new
   sessions. For other/previous model names, specify with --model.
     1. Default (recommended)  Opus 5.5 · Best for everyday, complex tasks
   ❯ 2. Opus ✔                 Opus 5.5 · Best for everyday, complex tasks
     3. Fable                  Fable 5.1 · Most capable for your hardest and …
     4. Sonnet                 Sonnet 5.5 · Most efficient for simpler tasks
     5. Haiku                  Haiku 5.5 · Fastest for quick answers
   ● High effort ←/→ to adjust
   Enter to set as default · s to use this session only · Esc to cancel`);
  assert.deepEqual(alias.rows.map(row => [row.label, row.resolved, row.cursor, row.current]), [
    ["Default (recommended)", "Opus 5.5", false, false], ["Opus", "Opus 5.5", true, true], ["Fable", "Fable 5.1", false, false],
    ["Sonnet", "Sonnet 5.5", false, false], ["Haiku", "Haiku 5.5", false, false]]);
  assert.equal(claude.claudeModelPickerRow(alias.rows, "claude-opus-5-5")?.label, "Opus", "2列目で決める。Default行は数えない");
  assert.equal(claude.claudeModelPickerRow(alias.rows, "claude-fable-5-2"), null, "別名がFable 5.1を指す画面に、Fable 5.2は無い");
  assert.equal(claude.claudeModelPickerRow(alias.rows, "Fable 5.1")?.label, "Fable");
  assert.equal(mac.effort, "medium");
  // effortの段と、effortに対応しない行。
  for (const [line, effort] of [["○ Low effort ←/→ to adjust", "low"], ["◉ xHigh effort ←/→ to adjust", "xhigh"],
    ["◈ Max effort ←/→ to adjust\n  May use excessive tokens resulting in long response times or overthinking.", "max"],
    ["○ Effort not supported for Haiku 4.5", null]]) {
    assert.equal(claude.claudeModelPicker(opened.replace("● High effort ←/→ to adjust", line)).effort, effort, line);
  }
  // 保存する選び方しか無い画面（sの案内が無い）。
  assert.equal(claude.claudeModelPicker(opened.replace(foot, "  Enter to confirm · Esc to cancel")).session_only, false);
  // 選ぶ画面でない物は拾わない。
  assert.equal(claude.claudeModelPicker(composer), null);
  assert.equal(claude.claudeModelPicker(confirm), null);
  assert.equal(claude.claudeModelPicker("  Select model\n  ❯ 1.  Default (recommended) ✔  Opus 5.5"), null);
});

test("選ぶ行: catalogのID・別名・表示名を、画面の行へ対応させる", () => {
  const rows = ["Default (recommended)", "Opus 5.5", "Fable 5.1", "Sonnet 5.5", "Haiku 5.5", "Haiku 4.5", "Sonnet 5", "Opus 5",
    "Fable 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Sonnet 4.6"].map((label, i) => ({ index: i + 1, label, cursor: false, current: false, resolved: null }));
  const pick = (model) => claude.claudeModelPickerRow([...rows].reverse(), model)?.index ?? null;
  assert.equal(pick("claude-opus-5-5"), 2);
  assert.equal(pick("opus"), 2, "別名は、その系統で番号が一番若い行");
  assert.equal(pick("Opus 5.5"), 2);
  assert.equal(pick("default"), 1);
  assert.equal(pick("sonnet"), 4);
  assert.equal(pick("claude-sonnet-5"), 7, "Sonnet 5 を Sonnet 5.5 と取り違えない");
  assert.equal(pick("claude-haiku-4-5-20251001"), 6);
  assert.equal(pick("claude-sonnet-4-6"), 13);
  assert.equal(pick("fable"), 3);
  assert.equal(pick("claude-opus-9-9"), null);
  assert.equal(pick("opus[1m]"), null);
  assert.equal(pick("gpt-5.6-sol"), null);
  // Kiro's seat (2026-11-14): versioned rows; the alias picks its family's newest row, never the Default row.
  const versioned = ["Default (Opus 5.5)", "Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5", "More models"]
    .map((label, i) => ({ index: i + 1, label, cursor: false, current: false, resolved: null }));
  assert.equal(claude.claudeModelPickerRow(versioned, "fable")?.label, "Fable 5.2");
  assert.equal(claude.claudeModelPickerRow(versioned, "opus")?.label, "Opus 5.5");
  // Alias rows with a newer versioned row of the same family: the newest version wins; only the alias row: that row.
  const mixed = [["Opus", "Opus 5.5"], ["Fable", "Fable 5.1"], ["Fable 5.2", null], ["Fable 5", null]]
    .map(([label, resolved], i) => ({ index: i + 1, label, cursor: false, current: false, resolved }));
  assert.equal(claude.claudeModelPickerRow(mixed, "fable")?.label, "Fable 5.2");
  assert.equal(claude.claudeModelPickerRow(mixed.slice(0, 2), "fable")?.label, "Fable");
});

test("番の最中のAlt+Pの切り替えは、/modelの行なしの結果の行を全部読める", () => {
  const screen = ["● working", "  ⎿  Model set to Opus 5.5 (claude-opus-5-5) for this session only", "● more", "  ⎿  Model set to Fable 5.2 for this session only",
    "  ⎿  Kept model as Sonnet 5.5", "  ⎿  something else"].join("\n");
  assert.deepEqual(claude.claudeModelSwitchResults(screen).map(row => row.scope), ["session_only", "session_only", "kept"]);
  // The notification a real 2.1.325 seat prints for an in-turn switch (lab 2026-11-15): indented, no ⎿ mark, one line.
  const plain = ["✽ Enchanting… (32s)", "                 Model set to sonnet (claude-sonnet-5-5) for this session only", "   Tip: something indented"].join("\n");
  assert.deepEqual(claude.claudeModelSwitchResults(plain), [{ scope: "session_only", line: "Model set to sonnet (claude-sonnet-5-5) for this session only" }]);
  assert.equal(claude.claudeModelSwitchResult(screen), null, "the /model-anchored reader still needs its command line");
});

test("切り替えの確かめと、閉じた後の知らせを読む", () => {
  assert.equal(claude.claudeModelSwitchConfirm(confirm), "yes_selected");
  assert.equal(claude.claudeModelSwitchConfirm(confirm.replace("  ❯ 1. Yes", "    1. Yes").replace("    2. No", "  ❯ 2. No")), "other_selected");
  assert.equal(claude.claudeModelSwitchConfirm(opened), null);
  // `/model opusplan` asks without a model name (2.1.325, Z27 lab): the same answer.
  assert.equal(claude.claudeModelSwitchConfirm("Switch model?\nYour next response will be slower\n  ❯ 1. Yes, switch\n    2. No, go back\n"), "yes_selected");
  const result = (line) => claude.claudeModelSwitchResult(`❯ /model\n  ⎿  ${line}\n${composer}`);
  assert.deepEqual(result("Set model to Opus 5.5 for this session only with high effort"),
    { scope: "session_only", line: "Set model to Opus 5.5 for this session only with high effort" });
  assert.equal(result("Set model to Opus 5.5 (default) for this session only with medium effort").scope, "session_only");
  assert.equal(result("Set model to Opus 5.5 and saved as your default for new sessions").scope, "saved_as_default");
  assert.equal(result("Kept model as Sonnet 5.5").scope, "kept");
  assert.equal(result("Model switch to Opus 5.5 was blocked by a PreModelSwitch hook: no").scope, "blocked");
  // 折り返した知らせも1件として読む。
  assert.equal(claude.claudeModelSwitchResult(`❯ /model\n  ⎿  Set model to Opus 5.5 (default) for this\n     session only with medium effort\n${composer}`).scope, "session_only");
  // 前の `/model` の知らせを、今回の物として読まない（今回の `/model` の下に、まだ知らせが無い）。
  assert.equal(claude.claudeModelSwitchResult(`❯ /model\n  ⎿  Set model to Haiku 5.5 for this session only with low effort\n❯ /model\n${composer}`), null);
  assert.equal(claude.claudeModelSwitchResult(composer), null);
  // `/model opusplan` (a141): the typed argument is the command line too; Claude Code saves it as the default (2.1.325).
  assert.equal(claude.claudeModelSwitchResult(`❯ /model opusplan\n  ⎿  Set model to Opus in plan mode, else Sonnet and saved as your default for\n     new sessions\n${composer}`).scope, "saved_as_default");
});

const hasTmux = process.platform !== "win32" && spawnSync("tmux", ["-V"]).status === 0;
const ptySkip = hasTmux ? false : "POSIX模擬CLIのPTY試験にはtmuxが必要";

// 模擬のClaude Code。`/model` で実物と同じ選ぶ画面を出す。Enterは「既定として保存」（savedのfileを書く）、sは「この会話だけ」。
async function withPickerClaude(options, run) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, "pty-")));
  const inputFile = path.join(dir, "input.jsonl");
  const saved = path.join(dir, "saved-as-default");
  const bin = path.join(dir, "claude.sh");
  fs.mkdirSync(path.join(dir, "bin"));
  // 実体の名前はclaudeにする（Aitermはpane内のprocess名でharnessの生存を見る）。
  const driver = path.join(dir, "bin", "claude");
  fs.writeFileSync(inputFile, "");
  fs.writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(driver)} "$@"\n`, { mode: 0o700 });
  fs.writeFileSync(driver, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "status" && args[2] === "--json") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" }));
  process.exit(0);
}
if (args.includes("--input-format")) {
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const request = JSON.parse(line);
    const models = [{ value: "default", displayName: "Default (recommended)" },
      { value: "opus", displayName: ${JSON.stringify(options.aliasOlder ? "Opus 5" : options.plainAlias ? "Opus" : "Opus 5.5")} },
      { value: "sonnet", displayName: "Sonnet 5.5" }, { value: "fable", displayName: ${JSON.stringify(options.plainAlias ? "Fable" : "Fable 5.2")} }, { value: "native-choice-42", displayName: "Fable 5.1" }];
    process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: request.request_id, response: { models } } }) + "\\n");
  });
} else {
fs.writeFileSync(${JSON.stringify(path.join(dir, "session-id"))}, args[args.indexOf("--session-id") + 1] ?? "");
const options = ${JSON.stringify(options)};
const ALL = ["low", "medium", "high", "xhigh", "max"];
// aliasPicker: 2.1.322の別名の行。3つ目は2列目に出る、その別名が今指す機種。
const rows = options.aliasPicker ? [["Default (recommended)", ALL, "Opus 5.5"], ["Opus", ALL, "Opus 5.5"], ["Fable", ALL, "Fable 5.1"],
  ["Sonnet", ALL, "Sonnet 5.5"], ["Haiku", ALL, "Haiku 5.5"]] : [["Default (recommended)", ALL], ["Opus 5.5", ALL], ["Fable 5.1", ALL], ["Sonnet 5.5", ALL], ["Haiku 5.5", ALL], ["Haiku 4.5", []],
  ["Sonnet 5", ALL], ["Opus 5", ALL], ["Fable 5", ALL], ["Opus 4.8", ALL], ["Opus 4.7", ALL],
  ["Opus 4.6", ["low", "medium", "high", "max"]], ["Sonnet 4.6", ["low", "medium", "high", "max"]],
  // 起きた後にClaude Codeが更新された席に出る、選べない行（macOSの実物 2026-10-12）。
  ...(options.staleRow ? [["Haiku 6", null]] : [])];
const label = { low: "Low", medium: "Medium", high: "High", xhigh: "xHigh", max: "Max" };
const rule = "─".repeat(60);
let mode = "composer", line = "", log = [], current = 3, cursor = 3, effort = "medium", picked = "medium", dropped = false;
// busy: a turn is running. "/model" typed then only queues as a user message; Alt+P (ESC p) opens the picker; a bare Esc stops the turn.
let busyTurn = !!options.busy;
// 本物と同じく、同じ場所へ描き直す（画面を消して送ると、前の表示が端末の履歴に残る）。
const render = (lines) => process.stdout.write("\\x1b[H" + lines.map(l => l + "\\x1b[K").join("\\n") + "\\n\\x1b[J");
const selectable = () => rows[cursor][1] !== null;
const supported = () => rows[cursor][1] ?? [];
// そのmodelに無い段は、1つ下の段で見せる。
const shown = () => { const list = supported(); return list.length === 0 ? null : list.includes(picked) ? picked : [...list].reverse().find(l => ALL.indexOf(l) < ALL.indexOf(picked)) ?? list[0]; };
function draw() {
  const top = ["Claude Code v2.1.296", ...log.slice(-8)];
  if (mode === "composer") return render([...top, rule, "❯ " + line, rule, "  ⏵⏵ bypass permissions on (shift+tab to cycle)" + (busyTurn ? " · esc to interrupt" : "")]);
  if (mode === "confirm") return render([...top, rule, "  Switch model?", "  Your next response will be slower and use more tokens",
    "  This conversation is cached for the current model. Switching to " + rows[cursor][0],
    "  means the full history gets re-read on your next message.", "  ❯ 1. Yes, switch to " + rows[cursor][0], "    2. No, go back"]);
  const start = Math.max(0, Math.min(cursor - 1, rows.length - 3));
  const view = rows.slice(start, start + 3).map(([name], i) => {
    const at = start + i;
    const mark = at === cursor ? "❯" : i === 0 && start > 0 ? "↑" : i === 2 && start + 3 < rows.length ? "↓" : " ";
    return "  " + mark + " " + String(at + 1) + ".  " + (name + (at === current ? " ✔" : "")).padEnd(24) + (rows[at][1] === null ? "  Update Claude Code to use this model" : rows[at][2] ? "  " + rows[at][2] + " · Some kind of work" : "  For some kind of work");
  });
  if (!selectable()) return render([...top, rule, "  Select model", "  Switch between Claude models. Your pick becomes the default for new",
    "  sessions. For other/previous model names, specify with --model.", ...view, "     … +" + (rows.length - 3) + " models", "  Esc to cancel"]);
  const level = shown();
  render((lines => options.clipFoot ? lines.slice(0, -2) : lines)([...top, rule, options.newLayout ? "  Choose a model" : "  Select model", "  Switch between Claude models. Your pick becomes the default for new",
    "  sessions. For other/previous model names, specify with --model.", ...view, "     … +" + (rows.length - 3) + " models",
    level ? "  ◐ " + label[level] + " effort" + (level === "medium" ? " (default)" : "") + " ←/→ to adjust" : "  ○ Effort not supported for " + rows[cursor][0],
    options.noSessionOnly ? "  Enter to confirm · Esc to cancel" : options.lowerFoot ? "  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel" : "  Enter to set as default · s to use this session only · Esc to cancel"]));
}
function apply(scope) {
  current = cursor; effort = shown() ?? effort;
  if (scope === "saved") fs.writeFileSync(${JSON.stringify(saved)}, rows[cursor][0] + " " + effort);
  log.push("  ⎿  " + (busyTurn ? "Model set to " : "Set model to ") + (rows[cursor][2] ?? rows[cursor][0]) + (scope === "saved" ? " and saved as your default for new sessions" : " for this session only" + (shown() ? " with " + effort + " effort" : "")));
  mode = "composer";
}
// 全画面の表示（別の画面）へ移る。起動コマンドの折り返しの印が残った行へ重ねて描くと、端末が行をつなげて読む。
process.stdout.write("\\x1b[?1049h");
process.stdin.setRawMode(true);
process.stdin.resume();
draw();
process.stdin.on("data", (chunk) => {
  const key = chunk.toString("utf8");
  fs.appendFileSync(${JSON.stringify(inputFile)}, JSON.stringify(key) + "\\n");
  if (mode === "composer" && busyTurn && key === "\\x1bp") { mode = "picker"; cursor = current; picked = effort; return draw(); }
  if (mode === "composer" && busyTurn && key === "\\x1b") { busyTurn = false; log.push("  ⎿  Interrupted by user"); return draw(); }
  if (mode === "composer") {
    for (const ch of key.replace(/\\x1b\\[20[01]~/g, "")) {
      if (ch !== "\\r") { if (ch >= " ") line += ch; continue; }
      const text = line; line = "";
      log.push("❯ " + text);
      if (text === "/model" && busyTurn) log.push("  ⎿  QUEUED:" + text);
      else if (text === "/model") { mode = "picker"; cursor = current; picked = effort; }
      else if (text.startsWith("/effort ")) log.push("  ⎿  Ultracode on (this session only): workflows");
      else log.push("  ⎿  PROMPT:" + text);
    }
    return draw();
  }
  if (mode === "confirm") {
    if (key === "\\r") apply("session"); else if (key === "\\x1b") mode = "picker";
    return draw();
  }
  const arrow = /^\\x1b[\\[O]([ABCD])$/.exec(key)?.[1];
  if (arrow && options.dropFirstKey && !dropped) { dropped = true; return; }
  if (arrow === "B") cursor = (cursor + 1) % rows.length;
  else if (arrow === "A") cursor = (cursor + rows.length - 1) % rows.length;
  else if (arrow === "C" || arrow === "D") {
    const list = supported(), at = list.indexOf(shown());
    if (at >= 0) picked = list[Math.max(0, Math.min(list.length - 1, at + (arrow === "C" ? 1 : -1)))];
  }
  else if (key === "s" && !options.noSessionOnly && selectable()) { if (options.cached && cursor !== current) mode = "confirm"; else apply("session"); }
  else if (key === "\\r" && selectable()) apply("saved");
  else if (key === "\\x1b") { log.push("  ⎿  Kept model as " + rows[current][0]); mode = "composer"; }
  draw();
});
}
`, { mode: 0o700 });
  const savedBin = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = bin;
  let sid;
  try {
    [sid] = await core.openAgent("claude", { agent_done: true, cwd: dir });
    await core.readOutput(sid, { wait: true, until: "bypass permissions", timeout: 5, raw: true });
    const keys = () => fs.readFileSync(inputFile, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse).join("")
      .replace(/\x1b\[20[01]~/g, "").replace(/\x1b[[O]A/g, "↑").replace(/\x1b[[O]B/g, "↓").replace(/\x1b[[O]C/g, "→").replace(/\x1b[[O]D/g, "←").replace(/\x1b/g, "⎋").replace(/\r/g, "⏎");
    const screen = async () => (await core.readOutput(sid, { screen: true, raw: true })).replace(/[ \t]+$/gmu, "");
    await run({ sid, keys, screen, saved: () => fs.existsSync(saved), launchedSessionId: () => fs.readFileSync(path.join(dir, "session-id"), "utf8") });
  } finally {
    if (sid) { try { core.closeSession(sid); } catch {} }
    if (savedBin === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = savedBin;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const done = (sid, model, reasoning_effort) => ({
  schema: "aiterm.agent-configure-result.v1", session_id: sid, provider: "claude", harness: "claude-code", model, reasoning_effort,
  // 席は通常の速度で起きる。fastを渡さない設定替えは、その状態を変えない（ADR 0114）。
  fast: false,
});

test("agent_configure: Claude native catalogの任意IDとaliasを表示名へ結び、先頭の同系列へ置換しない", { skip: ptySkip }, async () => {
  await withPickerClaude({ aliasOlder: true }, async ({ sid, screen, saved }) => {
    assert.deepEqual(await core.configureAgent(sid, { model: "native-choice-42" }), done(sid, "native-choice-42", null));
    assert.match(await screen(), /Set model to Fable 5\.1 for this session only/u);
    assert.deepEqual(await core.configureAgent(sid, { model: "opus" }), done(sid, "opus", null));
    assert.match(await screen(), /Set model to Opus 5 for this session only/u);
    assert.equal(saved(), false);
  });
});

// Kiro 2026-11-14: the seat's catalog names the alias without a version (`Fable`) on a versioned picker. It refused; now the
// family's newest row is selected.
test("agent_configure: catalogが版なしで名付けた別名は、版つきの画面でその系統の一番新しい行を選ぶ", { skip: ptySkip }, async () => {
  await withPickerClaude({ plainAlias: true }, async ({ sid, screen, saved }) => {
    assert.deepEqual(await core.configureAgent(sid, { model: "fable" }), done(sid, "fable", null));
    assert.match(await screen(), /Set model to Fable 5\.1 for this session only/u);
    assert.deepEqual(await core.configureAgent(sid, { model: "opus" }), done(sid, "opus", null));
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only/u);
    assert.equal(saved(), false);
  });
});

test("agent_configure: Claude Codeの席は、選ぶ画面の s（この会話だけ）で替え、既定として保存しない", { skip: ptySkip }, async () => {
  await withPickerClaude({}, async ({ sid, keys, screen, saved }) => {
    // 今はSonnet 5.5（4行目）・medium。IDで渡したOpus 5.5（2行目）をhighで選ぶ。
    assert.deepEqual(await core.configureAgent(sid, { model: "claude-opus-5-5", reasoning_effort: "high" }), done(sid, "claude-opus-5-5", "high"));
    assert.equal(resumeTemplate(sid).state,"confirmed");
    assert.equal(resumeTemplate(sid).reasoning_effort,"high");
    assert.equal(saved(), false, "Enter（既定として保存）を押していない");
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only with high effort/u);
    // 一周して行を集め（下へ13回）、2行目へ戻り（上へ2回）、effortを1段上げ、s。`/model <名前>` も `/effort` も打たない。
    assert.equal(keys(), `/model⏎${"↓".repeat(13)}↑↑→s`);
    assert.equal(core.observeSession(sid).state, "idle");

    // effortだけ: 今のmodelの行のまま、effortを変えて s。
    assert.deepEqual(await core.configureAgent(sid, { reasoning_effort: "low" }), done(sid, null, "low"));
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only with low effort/u);
    assert.ok(keys().endsWith("/model⏎←←s"), keys());
    assert.equal(resumeTemplate(sid).reasoning_effort,"low");
    assert.equal(resumeTemplate(sid).state,"confirmed");

    // modelだけ（別名）: effortは触らない。見えていない行（13行目）も選べる。
    assert.deepEqual(await core.configureAgent(sid, { model: "claude-sonnet-4-6" }), done(sid, "claude-sonnet-4-6", null));
    assert.match(await screen(), /Set model to Sonnet 4\.6 for this session only with low effort/u);
    assert.equal(resumeTemplate(sid).state,"unconfirmed");
    assert.deepEqual(await core.configureAgent(sid, { model: "opus" }), done(sid, "opus", null));
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only with low effort/u);
    assert.equal(saved(), false);
    assert.equal(/\/model \S|\/effort/u.test(keys()), false, keys());
  });
});

test("agent_configure: 2.1.354の小文字の足元でも、s（この会話だけ）で替える", { skip: ptySkip }, async () => {
  await withPickerClaude({ lowerFoot: true }, async ({ sid, screen, saved }) => {
    assert.deepEqual(await core.configureAgent(sid, { model: "claude-opus-5-5", reasoning_effort: "high" }), done(sid, "claude-opus-5-5", "high"));
    assert.equal(saved(), false);
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only with high effort/u);
  });
});

test("agent_configure: 別名の選ぶ画面では2列目の機種で行を決め、catalogと違う機種を指す別名は断る（selection_excluded・relaunch）", { skip: ptySkip }, async () => {
  await withPickerClaude({ aliasPicker: true }, async ({ sid, keys, screen, saved }) => {
    assert.deepEqual(await core.configureAgent(sid, { model: "opus", reasoning_effort: "high" }), done(sid, "opus", "high"));
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only with high effort/u);
    assert.deepEqual(await core.configureAgent(sid, { model: "claude-sonnet-5-5" }), done(sid, "claude-sonnet-5-5", null));
    assert.match(await screen(), /Set model to Sonnet 5\.5 for this session only/u);
    // catalogのfableはFable 5.2。画面の別名行FableはFable 5.1を指すので選ばない。
    for (const model of ["fable", "claude-fable-5-2"]) {
      await assert.rejects(core.configureAgent(sid, { model }), error => {
        assert.match(error.message, /CLAUDE_MODEL_NOT_IN_PICKER vendor=claude[\s\S]*Fable \(Fable 5\.1\)[\s\S]*model and reasoning_effort were not changed\./u);
        assert.deepEqual(error.configureRefusal, { code: "CLAUDE_MODEL_NOT_IN_PICKER", relaunch: true, selection_excluded: true });
        assert.equal(error.configurationFailure.outcome, "not_applied");
        return true;
      });
      assert.ok(keys().endsWith("⎋"), keys());
      assert.equal(core.observeSession(sid).state, "idle");
      assert.doesNotMatch(await screen(), /Set model to Fable/u);
    }
    // catalogにも無い機種は、起こし直しても使えない。
    await assert.rejects(core.configureAgent(sid, { model: "claude-opus-9-9" }),
      error => error.configureRefusal?.relaunch === false && error.configureRefusal.selection_excluded === true);
    assert.equal(saved(), false);
  });
});

test("agent_configure: 会話がcacheされている席では、切り替えの確かめを1番で進める。キーが1つ落ちても選べる", { skip: ptySkip }, async () => {
  await withPickerClaude({ cached: true, dropFirstKey: true }, async ({ sid, keys, screen, saved }) => {
    assert.deepEqual(await core.configureAgent(sid, { model: "opus", reasoning_effort: "xhigh" }), done(sid, "opus", "xhigh"));
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only with xhigh effort/u);
    assert.equal(saved(), false);
    assert.ok(keys().endsWith("→→s⏎"), keys());
    assert.equal(core.observeSession(sid).state, "idle");
  });
});

test("agent_configure: 選べない時は、選ぶ画面をEscで閉じて、何も変えずに断る", { skip: ptySkip }, async () => {
  await withPickerClaude({}, async ({ sid, keys, screen, saved }) => {
    const refused = async (opts, pattern) => {
      await assert.rejects(core.configureAgent(sid, opts), pattern);
      assert.equal(saved(), false);
      assert.ok(keys().endsWith("⎋"), keys());
      assert.equal(core.observeSession(sid).state, "idle", "選ぶ画面を閉じて入力待ちへ戻す");
      const now = await screen();
      assert.match(now, /Kept model as Sonnet 5\.5\n[\s\S]*$/u);
      assert.doesNotMatch(now, /Set model to/u);
      assert.equal(resumeTemplate(sid).state,"confirmed","a refusal before the setting changes retains the prior template");
    };
    // 選ぶ画面に無い機種。
    await refused({ model: "claude-opus-9-9" }, /CLAUDE_MODEL_NOT_IN_PICKER vendor=claude[\s\S]*claude-opus-9-9 is not on the Claude Code \/model picker screen \(available models: Default \(recommended\), Opus 5\.5,[\s\S]*model and reasoning_effort were not changed\./u);
    // effortに対応しない機種と、その機種に無い段。
    await refused({ model: "claude-haiku-4-5-20251001", reasoning_effort: "high" }, /CLAUDE_EFFORT_NOT_SELECTABLE[\s\S]*reasoning_effort cannot be selected for Haiku 4\.5\. model and reasoning_effort were not changed\./u);
    await refused({ model: "claude-opus-4-6", reasoning_effort: "xhigh" }, /CLAUDE_EFFORT_NOT_SELECTABLE[\s\S]*reasoning_effort=xhigh cannot be selected for Opus 4\.6/u);
    // 知らない値は、画面を開く前に断る。
    await assert.rejects(core.configureAgent(sid, { reasoning_effort: "impossible" }), /must be one of low\/medium\/high\/xhigh\/max\/ultracode\. Settings were not changed\./u);
    assert.equal(/\/effort/u.test(keys()), false);
  });
});

test("agent_configure: 「この会話だけ」の選び方が無いClaude Codeでは、既定を書き換える選び方へ落ちずに断る", { skip: ptySkip }, async () => {
  await withPickerClaude({ noSessionOnly: true }, async ({ sid, keys, saved }) => {
    await assert.rejects(core.configureAgent(sid, { model: "opus", reasoning_effort: "high" }),
      error => {
        assert.match(error.message, /CLAUDE_MODEL_SESSION_ONLY_UNAVAILABLE vendor=claude[\s\S]*The choice that rewrites the terminal default is not used\. model and reasoning_effort were not changed\./u);
        assert.deepEqual(error.configurationFailure, { schema: "aiterm.agent-configure-error.v1", session_id: sid, outcome: "not_applied", effect: "not_started" });
        return true;
      });
    assert.equal(saved(), false);
    assert.equal(keys(), "/model⏎⎋");
    assert.equal(core.observeSession(sid).state, "idle");
  });
});

test("agent_configure: 選べない行（席のClaude Codeが古い）を通り抜けて選べる。その行そのものは断る", { skip: ptySkip }, async () => {
  await withPickerClaude({ staleRow: true }, async ({ sid, keys, screen, saved }) => {
    // 行を集める途中で、選べない14行目（足元が「Esc to cancel」だけ）を通る。そこで止まらず、Enterも押さない。
    assert.deepEqual(await core.configureAgent(sid, { model: "opus", reasoning_effort: "high" }), done(sid, "opus", "high"));
    assert.match(await screen(), /Set model to Opus 5\.5 for this session only with high effort/u);
    assert.equal(keys(), `/model⏎${"↓".repeat(14)}↑↑→s`);
    await assert.rejects(core.configureAgent(sid, { model: "Haiku 6" }),
      /CLAUDE_MODEL_NOT_SELECTABLE vendor=claude[\s\S]*Haiku 6 cannot be selected in this seat's Claude Code[\s\S]*model and reasoning_effort were not changed\./u);
    assert.ok(keys().endsWith("⎋"), keys());
    assert.equal(core.observeSession(sid).state, "idle");
    assert.match(await screen(), /Kept model as Opus 5\.5/u);
    assert.equal(saved(), false);
  });
});

test("agent_configure: 選ぶ画面の形が変わって読めない時は、開いた画面をEscで閉じてから断る（席を塞がない）", { skip: ptySkip }, async () => {
  await withPickerClaude({ newLayout: true }, async ({ sid, keys, saved }) => {
    await assert.rejects(core.configureAgent(sid, { model: "opus", reasoning_effort: "high" }),
      /CLAUDE_MODEL_PICKER_NOT_SHOWN vendor=claude session=\S+ state=idle\/composer_ready\n[\s\S]*model and reasoning_effort were not changed\./u);
    assert.equal(saved(), false);
    assert.equal(keys(), "/model⏎⎋");
    assert.equal(core.observeSession(sid).state, "idle");
  });
});

test("pty_list: Claude Codeの席は、起動時に--session-idで渡した会話IDを構造の返りにも載せる", { skip: ptySkip }, async () => {
  await withPickerClaude({}, async ({ sid, launchedSessionId }) => {
    const listed = core.listSessionsResult().sessions.find((session) => session.session_id === sid);
    assert.equal(listed.harness, "claude-code");
    assert.match(listed.vendor_session_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    assert.equal(listed.vendor_session_id, launchedSessionId());
    assert.ok(core.listSessions().includes(`vendor_session_id=${listed.vendor_session_id}`), "文字の返りと同じ値");
  });
});

test("agent_configure: ultracodeはClaude Codeのsession設定なので、今までどおり /effort で送る", { skip: ptySkip }, async () => {
  await withPickerClaude({}, async ({ sid, keys, saved }) => {
    assert.deepEqual(await core.configureAgent(sid, { reasoning_effort: "ultracode" }), done(sid, null, "ultracode"));
    assert.equal(keys(), "/effort ultracode⏎");
    assert.equal(saved(), false);
  });
});

// b8 (Kiro, Owner order 2026-11-15): a running turn is switched in place. `/model` typed into a busy seat only queues (2.1.325), so
// the picker opens with Alt+P (ESC p, one key); no other Esc is sent, and no composer is waited for.
test("agent_configure: 番の最中のClaude席は、Alt+Pで選ぶ画面を開いて替える。/modelも余計なEscも打たず、番は続く", { skip: ptySkip }, async () => {
  await withPickerClaude({ busy: true }, async ({ sid, keys, screen, saved }) => {
    assert.equal(core.observeSession(sid).state, "busy");
    assert.deepEqual(await core.configureAgent(sid, { model: "claude-opus-5-5", reasoning_effort: "high" }), done(sid, "claude-opus-5-5", "high"));
    assert.match(await screen(), /Model set to Opus 5\.5 for this session only with high effort/u);
    assert.equal(saved(), false, "Enter（既定として保存）を押していない");
    assert.equal(keys(), `⎋p${"↓".repeat(13)}↑↑→s`, "/model を打たず、Escは開く1つ（ESC pの一部）だけ");
    assert.doesNotMatch(await screen(), /Interrupted|QUEUED/u);
    assert.equal(core.observeSession(sid).state, "busy", "番は止まっていない");
    assert.deepEqual(await core.configureAgent(sid, { reasoning_effort: "low" }), done(sid, null, "low"));
    assert.match(await screen(), /Model set to Opus 5\.5 for this session only with low effort/u);
  });
});

test("agent_configure: 番の最中は、fast・opusplan・ultracode・読めない段の変更を、何も打たずに断る", { skip: ptySkip }, async () => {
  await withPickerClaude({ busy: true }, async ({ sid, keys }) => {
    for (const request of [{ model: "opus", fast: true }, { fast: false }, { model: "opusplan" }, { reasoning_effort: "ultracode" }, { model: "opus", reasoning_effort: "nope" }]) {
      await assert.rejects(core.configureAgent(sid, request), /is not waiting for input/u, JSON.stringify(request));
    }
    assert.equal(keys(), "", "席へ何も打っていない");
  });
});

test("agent_configure: 番の最中に選ぶ画面を断った時も、画面を閉じるEsc以外は打たない", { skip: ptySkip }, async () => {
  await withPickerClaude({ busy: true, noSessionOnly: true }, async ({ sid, keys, screen }) => {
    await assert.rejects(core.configureAgent(sid, { model: "claude-opus-5-5" }), /CLAUDE_MODEL_SESSION_ONLY_UNAVAILABLE/u);
    assert.equal(keys(), "⎋p⎋", "開く⎋pと、選ぶ画面を閉じる⎋だけ");
    assert.doesNotMatch(await screen(), /Interrupted/u);
    assert.equal(core.observeSession(sid).state, "busy");
  });
});

// Z43: a picker taller than the pane has its foot cut and cannot be read. A picker left open would take the next typed message as keys.
test("agent_configure: 番の最中に選ぶ画面が読めない形で開いた時は、見出しがある間だけEscで閉じて断る。番は止めない", { skip: ptySkip }, async () => {
  await withPickerClaude({ busy: true, clipFoot: true }, async ({ sid, keys, screen }) => {
    await assert.rejects(core.configureAgent(sid, { model: "claude-opus-5-5" }), (error) =>
      /CLAUDE_MODEL_PICKER_NOT_SHOWN/u.test(error.message) && error.configureRefusal?.selection_excluded === true);
    assert.equal(keys(), "⎋p⎋", "開く⎋pと、見出しが見えている間に閉じる⎋だけ");
    assert.doesNotMatch(await screen(), /Select model|Interrupted/u);
    assert.equal(core.observeSession(sid).state, "busy");
  });
});
