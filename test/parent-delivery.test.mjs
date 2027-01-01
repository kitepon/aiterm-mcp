import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { test } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from 'node:child_process';
import { ParentDeliveryManager } from "../dist/parent-delivery.js";
import { CodexDeliveryError } from "../dist/codex-parent-receiver.js";
import { prepareClaudeHookRequest, claudeParentFromRequest, runClaudeResultHook, closeClaudeParentSession, submitClaudeParentAnswer } from "../dist/claude-parent-receiver.js";
import { cursorParentFromRequest, handleCursorHook, submitCursorParentAnswer } from "../dist/cursor-parent-receiver.js";

const parent = (suffix = "1") => ({ thread_id: `11111111-2222-4333-8444-55555555555${suffix}`, codex_home: path.join(os.tmpdir(), "親のCodex") });
const boundary = (session = "child", cursor = 0) => ({ session_id: session, launch_id: "a".repeat(32), vendor: "codex", harness: "codex-cli", event_cursor: cursor, operation_id: null });
const observation = (b, outcome = "done", turn = "turn-1") => ({ schema: "aiterm.agent-wait-result.v1", ...b, outcome,
  vendor_session_id: "vendor-session", turn_id: turn, malformed_events: 0, at: new Date().toISOString(), rate_limit: null, error: null });
const key = (session, cursor) => `${session}:${cursor}`;
async function until(condition) {
  const end = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("試験の条件が成立しませんでした");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
function records(root) {
  const result = [];
  const scan = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(file);
      else if (entry.name.endsWith(".json") && entry.name !== "owner.json") result.push({ file, value: JSON.parse(fs.readFileSync(file, "utf8")) });
    }
  };
  for (const directory of ["active", "results"]) scan(path.join(root, directory));
  return result;
}
function setup(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-delivery-"));
  const waiters = new Map();
  const observed = new Map();
  const answers = new Map([["turn-1", "一つ目の回答"], ["turn-2", "二つ目の回答"]]);
  const submitted = [];
  const managers = [];
  const dependencies = {
    processes: () => [{ pid: process.pid, started_identity: "fixture-parent" }],
    verify: async () => {},
    observe: async (session, options) => {
      const id = key(session, options.cursor);
      if (options.timeout === 0 || observed.has(id)) return observed.get(id) ?? observation(boundary(session, options.cursor), "running", null);
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject };
        const list = waiters.get(id) ?? [];
        list.push(waiter); waiters.set(id, list);
        options.signal?.addEventListener("abort", () => {
          waiters.set(id, (waiters.get(id) ?? []).filter(item => item !== waiter));
          reject(new Error("観測を停止しました"));
        }, { once: true });
      });
    },
    answer: async (_session, options) => {
      assert.equal(options.raw, true);
      const text = answers.get(options.completion.turn_id);
      return { text, display: text, turn_id: options.completion.turn_id, raw_chars: text.length, harness: "codex-cli", vendor: "codex" };
    },
    submit: async (target, id, text) => {
      submitted.push({ target, id, text });
      return { queued_submission_id: `queue-${id}` };
    },
    ...overrides,
  };
  const create = () => {
    const manager = new ParentDeliveryManager({ root, dependencies }); managers.push(manager); return manager;
  };
  const finish = (b, turn = "turn-1", outcome = "done") => {
    const value = observation(b, outcome, turn);
    observed.set(key(b.session_id, b.event_cursor), value);
    for (const waiter of waiters.get(key(b.session_id, b.event_cursor)) ?? []) waiter.resolve(value);
    waiters.delete(key(b.session_id, b.event_cursor));
  };
  t.after(async () => { for (const manager of managers) await manager.close(); fs.rmSync(root, { recursive: true }); });
  return { root, create, finish, submitted, answers, observed };
}

test("親ごとの宛先を記録し、子の完了後に本文を一度ずつ自動配送する", async (t) => {
  const h = setup(t); const manager = h.create();
  const first = manager.request(parent("1")); const second = manager.request(parent("2"));
  await first.before_send(boundary("one"));
  await second.before_send(boundary("two"));
  assert.equal(first.result().state, "waiting");
  assert.equal(h.submitted.length, 0);
  h.finish(boundary("one")); h.finish(boundary("two"), "turn-2");
  await until(() => manager.status("one")[0]?.state === "submitted" && manager.status("two")[0]?.state === "submitted");
  assert.equal(h.submitted.length, 2);
  assert.match(h.submitted.find(v => v.target.thread_id === parent("1").thread_id).text, /一つ目の回答$/);
  assert.match(h.submitted.find(v => v.target.thread_id === parent("2").thread_id).text, /二つ目の回答$/);
  assert.equal("text" in manager.status("one")[0], false, "観測receiptへ本文を出さない");
});

test("子が回答を空で終えた時は、完了として知らせの文を親へ届ける", async (t) => {
  const h = setup(t); const manager = h.create();
  h.answers.set("turn-empty", "");
  const request = manager.request(parent("1"));
  await request.before_send(boundary("empty-child"));
  h.finish(boundary("empty-child"), "turn-empty");
  await until(() => manager.status("empty-child")[0]?.state === "submitted");
  assert.equal(h.submitted.length, 1);
  assert.match(h.submitted[0].text, /\noutcome=done\n\nThe child's turn completed, but the answer body was empty\.$/);
  assert.equal(records(h.root)[0].value.child_outcome, "done");
});

test("typed child failure survives saving and delivery; mismatched evidence never reaches either", async t => {
  for (const mismatch of [false, true]) {
    const b = { ...boundary("failure-child"), input_id: "b".repeat(32) };
    const failure = { category: "capacity", execution: "started", terminal: true, future_effects: "unknown",
      boundary: { event_cursor: b.event_cursor, operation_id: null, turn_id: "failed-turn", input_id: (mismatch ? "c" : "b").repeat(32) } };
    const h = setup(t, { observe: async () => ({ ...observation(b, "error", "failed-turn"), failure, error: "capacity", error_kind: "server_overloaded" }) });
    const manager = h.create(), request = manager.request(parent());
    await request.before_send(b);
    await until(() => h.submitted.length === 1);
    const saved = records(h.root)[0].value;
    if (mismatch) {
      assert.equal(saved.child_failure, undefined); assert.doesNotMatch(h.submitted[0].text, /failure=/);
      assert.match(h.submitted[0].text, /AGENT_RESULT_UNAVAILABLE/);
    } else {
      assert.deepEqual(saved.child_failure, failure); assert.equal(saved.child_vendor_session_id, "vendor-session");
      assert.deepEqual(manager.status("failure-child")[0].child_failure, failure);
      assert.match(h.submitted[0].text, /failure=.*"execution":"started"/);
    }
  }
});

test("Claude親の初手とfollow-upをそれぞれのhookへ渡し、前の本文を保持する", async t => {
  const h = setup(t, { submit: submitClaudeParentAnswer });
  const root = path.join(h.root, 'hooks');
  const manager = h.create();
  for (const [n, turn] of [[1, 'turn-1'], [2, 'turn-2']]) {
    const input = { session_id: 'dd95c72d-aa83-42fe-a6c5-19b202c39478', tool_use_id: `toolu_follow_${n}` };
    prepareClaudeHookRequest(input, root);
    const parent = claudeParentFromRequest('claude-code', { 'claudecode/toolUseId': input.tool_use_id }, root);
    const request = manager.request(parent);
    const b = boundary('claude-child', n * 100);
    await request.before_send(b);
    let text;
    const hook = runClaudeResultHook(input, value => { text = value; }, root);
    h.finish(b, turn);
    assert.equal(await hook, 2);
    await until(() => request.result().state === 'submitted');
    assert.ok(text.endsWith(h.answers.get(turn)));
  }
  const saved = records(h.root).filter(item => item.value.boundary.session_id === 'claude-child');
  assert.deepEqual(saved.map(item => item.value.text).sort(), ['一つ目の回答', '二つ目の回答'].sort());
});

test("Claude親終了後にMCPを再起動しても、子の確定本文を保存して配送失敗を明示する", async t => {
  const h = setup(t, { submit: submitClaudeParentAnswer });
  const root = path.join(h.root, 'hooks');
  const input = { session_id: 'dd95c72d-aa83-42fe-a6c5-19b202c39478', tool_use_id: 'toolu_closed_recovery' };
  prepareClaudeHookRequest(input, root);
  const parent = claudeParentFromRequest('claude-code', { 'claudecode/toolUseId': input.tool_use_id }, root);
  const first = h.create();
  await first.request(parent).before_send(boundary('closed-parent-child'));
  await first.close();
  closeClaudeParentSession(input, root);
  const next = h.create();
  await next.recover();
  h.finish(boundary('closed-parent-child'));
  await until(() => next.status('closed-parent-child')[0]?.state === 'failed');
  assert.equal(records(h.root)[0].value.text, '一つ目の回答');
  assert.equal(next.status('closed-parent-child')[0].error_code, 'CLAUDE_PARENT_SESSION_CLOSED');
});

test("Claudeの記録は旧版の保存場所へ混ぜず、Codexと同じ子の予約を共有する", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiterm-parent-namespaces-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const code = `
    import assert from 'node:assert/strict';
    import * as fs from 'node:fs';
    import * as path from 'node:path';
    import { ParentDeliveryManager } from './dist/parent-delivery.js';
    import { ensureStateRoot } from './dist/agent-shared.js';
    import { prepareClaudeHookRequest, claudeParentFromRequest } from './dist/claude-parent-receiver.js';
    const dependencies = { processes: () => [{pid:process.pid,started_identity:'fixture'}], verify: async()=>{},
      observe: async(_id,o) => { if(o.timeout===0) return {outcome:'running'}; return new Promise((_r,reject)=>o.signal.addEventListener('abort',()=>reject(new Error('終了')))); } };
    const claude = new ParentDeliveryManager({parent_kind:'claude',dependencies});
    const codex = new ParentDeliveryManager({dependencies});
    const root=path.join(ensureStateRoot(),'hooks');
    prepareClaudeHookRequest({session_id:'dd95c72d-aa83-42fe-a6c5-19b202c39478',tool_use_id:'toolu_namespaces'},root);
    const p=claudeParentFromRequest('claude-code',{'claudecode/toolUseId':'toolu_namespaces'},root);
    const b=${JSON.stringify(boundary('shared-child'))};
    await claude.request(p).before_send(b);
    assert.equal(codex.status('shared-child').length,1);
    await assert.rejects(codex.request(${JSON.stringify(parent())}).before_send(b), /PARENT_RESULT_PENDING/);
    const codexActive=path.join(ensureStateRoot(),'parent-deliveries','active');
    for(const owner of fs.readdirSync(codexActive)) assert.deepEqual(fs.readdirSync(path.join(codexActive,owner)).sort(),['alive','owner.json']);
    await claude.close(); await codex.close();
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8', timeout: 10000, env: { ...process.env, TMPDIR: dir, TEMP: dir, XDG_RUNTIME_DIR: dir },
  });
  assert.equal(result.status, 0, result.stderr);
});

test("Cursorの記録は専用の保存場所へ分け、子の予約はCodexと共有する", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-namespace-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const code = `
    import assert from 'node:assert/strict';
    import * as fs from 'node:fs';
    import * as path from 'node:path';
    import { ParentDeliveryManager } from './dist/parent-delivery.js';
    import { ensureStateRoot } from './dist/agent-shared.js';
    import { cursorParentFromRequest } from './dist/cursor-parent-receiver.js';
    const dependencies = { processes: () => [{pid:process.pid,started_identity:'fixture'}], verify: async()=>{},
      observe: async(_id,o) => { if(o.timeout===0) return {outcome:'running'}; return new Promise((_r,reject)=>o.signal.addEventListener('abort',()=>reject(new Error('終了')))); } };
    const hooksFile = path.join(${JSON.stringify(dir)}, 'hooks.json');
    fs.writeFileSync(hooksFile, JSON.stringify({ hooks: { postToolUse: [{ command: 'node cursor-parent-hook.js' }], afterMCPExecution: [{ command: 'node cursor-parent-hook.js' }] } }));
    const cursor = new ParentDeliveryManager({ parent_kind: 'cursor', dependencies });
    const codex = new ParentDeliveryManager({ dependencies });
    const parent = cursorParentFromRequest('cursor-vscode', { hookRoot: path.join(${JSON.stringify(dir)}, 'hook-state'), hooksFile });
    const b = ${JSON.stringify(boundary("cursor-shared"))};
    await cursor.request(parent).before_send(b);
    assert.equal(codex.status('cursor-shared').length, 1);
    await assert.rejects(codex.request(${JSON.stringify(parent())}).before_send(b), /PARENT_RESULT_PENDING/);
    const cursorActive = path.join(ensureStateRoot(), 'cursor-parent-deliveries', 'active');
    assert.ok(fs.readdirSync(cursorActive).some(name => fs.readdirSync(path.join(cursorActive, name)).some(file => file.endsWith('.json') && file !== 'owner.json')));
    const codexActive = path.join(ensureStateRoot(), 'parent-deliveries', 'active');
    for (const owner of fs.readdirSync(codexActive)) assert.deepEqual(fs.readdirSync(path.join(codexActive, owner)).sort(), ['alive', 'owner.json']);
    await cursor.close(); await codex.close();
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8", timeout: 10000, env: { ...process.env, TMPDIR: dir, TEMP: dir, XDG_RUNTIME_DIR: dir },
  });
  assert.equal(result.status, 0, result.stderr);
});

test("Cursor親は回答を保存し、hookが受け取るとsubmittedになる", async (t) => {
  const h = setup(t, { submit: (target, id, text) => submitCursorParentAnswer(target, id, text, 2000) });
  const hookRoot = path.join(h.root, "cursor-hooks");
  const hooksFile = path.join(h.root, "hooks.json");
  fs.writeFileSync(hooksFile, JSON.stringify({ version: 1, hooks: {
    postToolUse: [{ command: "node cursor-parent-hook.js" }],
    afterMCPExecution: [{ command: "node cursor-parent-hook.js" }],
  } }));
  const cursorParent = cursorParentFromRequest("cursor-vscode", { hookRoot, hooksFile });
  const request = h.create().request(cursorParent);
  const b = boundary("cursor-child");
  await request.before_send(b);
  const deliveryId = request.result().delivery_id;
  assert.equal(request.wait_process().args[2], deliveryId);
  h.finish(b);
  const answer = path.join(hookRoot, "deliveries", deliveryId, "answer.json");
  await until(() => fs.existsSync(answer));
  const early = await handleCursorHook(JSON.stringify({ hook_event_name: "postToolUse", conversation_id: "conv-1", tool_name: "Read" }), hookRoot);
  assert.equal(early.additional_context, undefined);
  await handleCursorHook(JSON.stringify({
    hook_event_name: "afterMCPExecution", conversation_id: "conv-1", tool_name: "MCP:agent_launch",
    result_json: { structuredContent: { parent_delivery: { delivery_id: deliveryId } } },
  }), hookRoot);
  const injected = await handleCursorHook(JSON.stringify({ hook_event_name: "postToolUse", conversation_id: "conv-1", tool_name: "Shell" }), hookRoot);
  assert.match(injected.additional_context, /一つ目の回答$/);
  await until(() => request.result().state === "submitted");
  assert.equal(request.result().error_code, null);
});

test("Cursor親が受け取らないとfailedになり、本文は残る", async (t) => {
  const h = setup(t, { submit: (target, id, text) => submitCursorParentAnswer(target, id, text, 30) });
  const hookRoot = path.join(h.root, "cursor-hooks");
  const hooksFile = path.join(h.root, "hooks.json");
  fs.writeFileSync(hooksFile, JSON.stringify({ hooks: {
    postToolUse: [{ command: "x cursor-parent-hook.js" }],
    afterMCPExecution: [{ command: "x cursor-parent-hook.js" }],
  } }));
  const request = h.create().request(cursorParentFromRequest("cursor-vscode", { hookRoot, hooksFile }));
  const b = boundary("cursor-unclaimed");
  await request.before_send(b);
  h.finish(b);
  await until(() => request.result().state === "failed");
  assert.equal(request.result().error_code, "CURSOR_PARENT_DELIVERY_UNCLAIMED");
  assert.match(records(h.root).find(item => item.value.boundary.session_id === "cursor-unclaimed").value.text, /一つ目の回答$/);
});

test("初手が即完了しても回収し、保存した本文は次の回答で置換されない", async (t) => {
  const h = setup(t); const manager = h.create();
  h.finish(boundary());
  const first = manager.request(parent()); await first.before_send(boundary());
  await until(() => first.result().state === "submitted");
  h.answers.set("turn-1", "書き換えた値");
  const second = manager.request(parent()); await second.before_send(boundary("child", 100));
  h.finish(boundary("child", 100), "turn-2");
  await until(() => second.result().state === "submitted");
  assert.match(h.submitted[0].text, /一つ目の回答$/);
  assert.equal(records(h.root).find(v => v.value.delivery_id === first.result().delivery_id).value.text, "一つ目の回答");
});

test("同じ子への並行dispatchは前の回答を保存するまで拒否する", async (t) => {
  const h = setup(t); const manager = h.create();
  const result = await Promise.allSettled([manager.request(parent()).before_send(boundary()), manager.request(parent("2")).before_send(boundary())]);
  assert.equal(result.filter(v => v.status === "fulfilled").length, 1);
  assert.match(result.find(v => v.status === "rejected").reason.message, /PARENT_RESULT_PENDING/);
  assert.equal(records(h.root).length, 1);
});

test("別のMCP接続から同じ子へ同時dispatchしても一つだけ受け付ける", async (t) => {
  const h = setup(t); const a = h.create(); const b = h.create();
  const result = await Promise.allSettled([a.request(parent()).before_send(boundary()), b.request(parent("2")).before_send(boundary())]);
  assert.equal(result.filter(v => v.status === "fulfilled").length, 1);
  assert.match(result.find(v => v.status === "rejected").reason.message, /PARENT_RESULT_PENDING/);
  assert.equal(records(h.root).length, 1);
});

test("送信拒否と結果不明を区別し、回答本文を保存して再送しない", async (t) => {
  for (const unknown of [false, true]) {
    let count = 0;
    const h = setup(t, { submit: async () => { count++; throw new CodexDeliveryError("CODEX_RECEIVER_TIMEOUT", "試験", unknown); } });
    const manager = h.create(); const request = manager.request(parent());
    await request.before_send(boundary()); h.finish(boundary());
    await until(() => request.result().state === (unknown ? "unknown" : "failed"));
    await manager.close();
    const resumed = h.create(); await resumed.recover();
    assert.equal(count, 1);
    assert.equal(records(h.root)[0].value.text, "一つ目の回答");
    assert.equal(resumed.status("child")[0].error_code, "CODEX_RECEIVER_TIMEOUT");
  }
});

test("MCP再起動後は保存した未送信回答を同じ親へ配送し、複数processの回収を重複させない", async (t) => {
  const h = setup(t); const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  await manager.close();
  const stored = records(h.root)[0];
  Object.assign(stored.value, { state: "ready", text: "保存済みの本文", child_outcome: "done", child_turn_id: "turn-1" });
  fs.writeFileSync(stored.file, JSON.stringify(stored.value));
  const a = h.create(); const b = h.create(); await Promise.all([a.recover(), b.recover()]);
  await until(() => a.status("child")[0]?.state === "submitted");
  assert.equal(h.submitted.length, 1);
  assert.equal(h.submitted[0].target.thread_id, parent().thread_id);
  assert.match(h.submitted[0].text, /保存済みの本文$/);
});

test("キュー送信中のMCP終了は、本文を保持して次の持ち主が送り直す", async (t) => {
  const h = setup(t); const manager = h.create();
  await manager.request(parent()).before_send(boundary()); await manager.close();
  const stored = records(h.root)[0];
  Object.assign(stored.value, { state: "sending", text: "失ってはいけない本文", child_outcome: "done" });
  fs.writeFileSync(stored.file, JSON.stringify(stored.value));
  const resumed = h.create(); await resumed.recover();
  await until(() => resumed.status("child")[0]?.state === "submitted");
  assert.equal(h.submitted.length, 1);
  assert.match(h.submitted[0].text, /失ってはいけない本文$/);
});

test("送り直しが二重配送として断られた記録は、failedでもsubmittedでもなくunknownにする", async (t) => {
  const h = setup(t, { submit: async () => { throw new CodexDeliveryError("CODEX_DELIVERY_DUPLICATE", "試験", false); } });
  const manager = h.create();
  await manager.request(parent()).before_send(boundary()); await manager.close();
  const stored = records(h.root)[0];
  Object.assign(stored.value, { state: "sending", text: "本文", child_outcome: "done" });
  fs.writeFileSync(stored.file, JSON.stringify(stored.value));
  const resumed = h.create(); await resumed.recover();
  await until(() => resumed.status("child")[0]?.error_code === "CODEX_DELIVERY_DUPLICATE");
  assert.equal(resumed.status("child")[0].state, "unknown");
});

test("読めない記録が1件あっても、他の記録は回収し、読めない記録は残す", async (t) => {
  const h = setup(t); const manager = h.create();
  await manager.request(parent()).before_send(boundary()); await manager.close();
  const stored = records(h.root)[0];
  Object.assign(stored.value, { state: "ready", text: "本文", child_outcome: "done" });
  fs.writeFileSync(stored.file, JSON.stringify(stored.value));
  const bad = path.join(path.dirname(stored.file), "00000000-0000-4000-8000-000000000000.json");
  fs.writeFileSync(bad, "{");
  const resumed = h.create(); await resumed.recover();
  await until(() => resumed.status("child")[0]?.state === "submitted");
  assert.equal(h.submitted.length, 1);
  assert.equal(fs.readFileSync(bad, "utf8"), "{");
  await resumed.prepare(parent());
});

test("MCP切断中も子の依頼を失わず、再接続後に同じ完了境界から回収する", async (t) => {
  const h = setup(t); const manager = h.create();
  await manager.request(parent()).before_send(boundary()); await manager.close();
  h.finish(boundary());
  const resumed = h.create(); await resumed.recover();
  await until(() => resumed.status("child")[0]?.state === "submitted");
  assert.equal(h.submitted.length, 1);
});

test("子のエラー・利用上限・closeは成功回答にせず終了状態を配送する", async (t) => {
  const h = setup(t); const manager = h.create();
  for (const outcome of ["error", "rate_limited", "closed"]) {
    const b = boundary(outcome); await manager.request(parent()).before_send(b); h.finish(b, null, outcome);
  }
  await until(() => h.submitted.length === 3);
  for (const outcome of ["error", "rate_limited", "closed"]) assert.ok(h.submitted.some(v => v.text.includes(`outcome=${outcome}`)));
});

// 実被弾: 総process約1900のmacOSで、aiterm-mcp 18個が5秒おきに`ps -axww`を2回ずつ呼び、約1.4コア分を使い続けた。
test("回収処理は、生存を確かめる相手が居ない時はOSへprocessを問い合わせない", async (t) => {
  const calls = [];
  const h = setup(t, { processes: (pids) => { calls.push(pids); return [{ pid: process.pid, started_identity: "fixture-parent" }]; } });
  const manager = h.create();
  await manager.recover(); await manager.recover();
  // 自分の開始時刻を引く1回だけ。相手の居ない回収では呼ばない。
  assert.deepEqual(calls, [[process.pid]]);
  // closeした持ち主の記録を引き取る時も、生存確認は要らない。
  await manager.request(parent()).before_send(boundary());
  await manager.close();
  const next = h.create(); await next.recover();
  assert.equal(next.status("child").length, 1);
  assert.deepEqual(calls, [[process.pid], [process.pid]]);
});

test("回収処理は、closeしていない他の持ち主のpidだけを問い合わせ、生きていれば記録を引き取らない", async (t) => {
  const calls = [];
  const alive = [{ pid: process.pid, started_identity: "fixture-parent" }, { pid: 424242, started_identity: "other-start" }];
  let clock = 0;
  const h = setup(t, { exists: () => true, now: () => clock,
    processes: (pids) => { calls.push(pids); return alive.filter(row => pids.includes(row.pid)); } });
  const otherDir = path.join(h.root, "active", "424242-other");
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(path.join(otherDir, "owner.json"), JSON.stringify({ pid: 424242, started_identity: "other-start", closed: false }));
  const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  const [stored] = records(h.root);
  const moved = path.join(otherDir, path.basename(stored.file));
  await manager.close();
  // 他の持ち主の記録として置き直す
  fs.renameSync(stored.file, moved);
  const next = h.create();
  await next.recover();
  // 問い合わせるのは自分（起動時の1回）か、closeしていない他の持ち主だけ。closeした前の持ち主は問い合わせない。
  assert.ok(calls.every(pids => pids.length === 1 && (pids[0] === process.pid || pids[0] === 424242)), JSON.stringify(calls));
  assert.ok(calls.some(pids => pids[0] === 424242));
  assert.equal(fs.existsSync(moved), true);
  // 照合した後の確認はpidの存在だけを見る。開始時刻の照合（processの起動を伴う）は60秒に1回。
  const queried = calls.length;
  clock += 5_000; await next.recover(); clock += 5_000; await next.recover();
  assert.equal(calls.length, queried);
  // 同じpidでも開始時刻が違えば別process。次の照合で記録を引き取る。
  alive[1].started_identity = "reused-pid";
  clock += 50_000; await next.recover();
  assert.equal(calls.length, queried + 1);
  assert.equal(fs.existsSync(moved), false);
  assert.equal(next.status("child").length, 1);
});

test("回収処理は、pidが無くなった持ち主の記録を、processを問い合わせずに引き取る", async (t) => {
  const calls = [];
  const h = setup(t, { exists: (pid) => pid === process.pid,
    processes: (pids) => { calls.push(pids); return [{ pid: process.pid, started_identity: "fixture-parent" }]; } });
  const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  const [stored] = records(h.root);
  await manager.close();
  // 終了した持ち主の記録として置き直す
  const otherDir = path.join(h.root, "active", "424242-gone");
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(path.join(otherDir, "owner.json"), JSON.stringify({ pid: 424242, started_identity: "gone-start", closed: false }));
  fs.renameSync(stored.file, path.join(otherDir, path.basename(stored.file)));
  const next = h.create(); await next.recover();
  assert.equal(next.status("child").length, 1);
  // 引き取り終えた保存場所は消す。
  assert.equal(fs.existsSync(otherDir), false);
  assert.ok(calls.every(pids => pids.length === 1 && pids[0] === process.pid), JSON.stringify(calls));
});

const ownerDirs = root => fs.readdirSync(path.join(root, "active")).sort();
function plantOwner(root, name, owner) {
  const directory = path.join(root, "active", name);
  fs.mkdirSync(directory, { recursive: true });
  if (owner) fs.writeFileSync(path.join(directory, "owner.json"), JSON.stringify(owner));
  return directory;
}

// 実被弾: Windows 11で、aiterm-mcp 1つが約2.5秒おきにPowerShellを起こし続けた（長く動く4つで85秒に約260回）。
// 終了した持ち主の保存場所が約1,600残り、そのpidが別のprocessへ使い回されていた。別のprocessと分かっても覚えず、5秒おきに照合し直していた。
test("回収処理は、pidが別のprocessへ使い回された持ち主を閉じ、照合を繰り返さない", async (t) => {
  const calls = [];
  let reuser = true;
  let clock = 0;
  const h = setup(t, { exists: (pid) => pid === process.pid || (pid === 424242 && reuser), now: () => clock,
    processes: (pids) => { calls.push(pids); return [{ pid: process.pid, started_identity: "fixture-parent" },
      { pid: 424242, started_identity: "another-process" }].filter(row => pids.includes(row.pid)); } });
  const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  const [stored] = records(h.root);
  await manager.close();
  const stale = plantOwner(h.root, "424242-stale", { pid: 424242, started_identity: "owner-start", closed: false });
  fs.renameSync(stored.file, path.join(stale, path.basename(stored.file)));
  const next = h.create(); await next.recover();
  assert.equal(next.status("child").length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stale, "owner.json"), "utf8")),
    { pid: 424242, started_identity: "owner-start", closed: true, closed_reason: "pid_reused" });
  // そのpidを別のprocessが使っている間は残す。照合は1回だけ。
  const queried = calls.filter(pids => pids.includes(424242)).length;
  assert.equal(queried, 1);
  for (let i = 0; i < 30; i++) { clock += 5_000; await next.recover(); }
  assert.equal(calls.filter(pids => pids.includes(424242)).length, queried);
  assert.equal(fs.existsSync(stale), true);
  // pidが空いたら消す。
  reuser = false; clock += 5_000; await next.recover();
  assert.equal(fs.existsSync(stale), false);
  assert.equal(calls.filter(pids => pids.includes(424242)).length, queried);
});

// 実被弾: Windows 11で、終了したprocessのpidが空かずに残っていた（誰かがhandleを握っている）。権限の低いprocessからは
// 「居るが開けない」（EPERM）と見え、OSのprocess表には無い。持ち主を閉じないと、前の版の回収が5秒おきに照会し続ける。
test("回収処理は、pidは居ると出るがprocess表に無い持ち主を閉じ、照合を繰り返さない", async (t) => {
  const calls = [];
  let lingering = true;
  let clock = 0;
  const h = setup(t, { exists: (pid) => pid === process.pid || (pid === 424242 && lingering), now: () => clock,
    processes: (pids) => { calls.push(pids); return [{ pid: process.pid, started_identity: "fixture-parent" }].filter(row => pids.includes(row.pid)); } });
  const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  const [stored] = records(h.root);
  await manager.close();
  const ended = plantOwner(h.root, "424242-ended", { pid: 424242, started_identity: "owner-start", closed: false });
  fs.renameSync(stored.file, path.join(ended, path.basename(stored.file)));
  const next = h.create(); await next.recover();
  assert.equal(next.status("child").length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ended, "owner.json"), "utf8")),
    { pid: 424242, started_identity: "owner-start", closed: true, closed_reason: "process_gone" });
  const queried = () => calls.filter(pids => pids.includes(424242)).length;
  assert.equal(queried(), 1);
  for (let i = 0; i < 30; i++) { clock += 5_000; await next.recover(); }
  assert.equal(queried(), 1);
  // pidが空くまでは残し、空いたら消す。
  assert.equal(fs.existsSync(ended), true);
  lingering = false; clock += 5_000; await next.recover();
  assert.equal(fs.existsSync(ended), false);
});

test("回収処理は、開始時刻を読めない持ち主を60秒に1回だけ問い合わせ、閉じずに残す", async (t) => {
  const calls = [];
  let clock = 0;
  // process表にpidはあるが、開始時刻を読めない。生きている持ち主かもしれない。
  const h = setup(t, { exists: () => true, now: () => clock,
    processes: (pids) => { calls.push(pids); return [{ pid: process.pid, started_identity: "fixture-parent" },
      { pid: 424242, started_identity: null }].filter(row => pids.includes(row.pid)); } });
  const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  const [stored] = records(h.root);
  await manager.close();
  const unknown = plantOwner(h.root, "424242-unknown", { pid: 424242, started_identity: "owner-start", closed: false, removal_safe: true });
  fs.renameSync(stored.file, path.join(unknown, path.basename(stored.file)));
  const next = h.create(); await next.recover();
  // 今までどおり記録は引き取る。閉じた印は付けず、消さない。
  assert.equal(next.status("child").length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(unknown, "owner.json"), "utf8")).closed, false);
  const queried = () => calls.filter(pids => pids.includes(424242)).length;
  assert.equal(queried(), 1);
  for (let i = 0; i < 11; i++) { clock += 5_000; await next.recover(); }
  assert.equal(queried(), 1);
  clock += 5_000; await next.recover();
  assert.equal(queried(), 2);
  assert.equal(fs.existsSync(unknown), true);
});

// 生きている印（ADR 0112）。2026-10-12、Windowsの端末で、23個のMCP processが互いの開始時刻を確かめるために
// PowerShellを毎秒4回起こしていた。印が新しい持ち主は、OSへ聞かずに生きていると読む。
const beat = (dir, at) => { const file = path.join(dir, "alive"); fs.writeFileSync(file, ""); fs.utimesSync(file, new Date(at), new Date(at)); };

test("回収処理は、生きている印が新しい持ち主を、OSへ問い合わせずに生きていると読む。印が古くなったら開始時刻で照合する", async (t) => {
  const calls = [];
  let clock = 0, wall = Date.parse("2026-10-12T01:00:00Z");
  const alive = [{ pid: process.pid, started_identity: "fixture-parent" }, { pid: 424242, started_identity: "owner-start" }];
  const h = setup(t, { exists: () => true, now: () => clock, wall: () => wall,
    processes: (pids) => { calls.push(pids); return alive.filter(row => pids.includes(row.pid)); } });
  const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  const [stored] = records(h.root);
  await manager.close();
  const other = plantOwner(h.root, "424242-beating", { pid: 424242, started_identity: "owner-start", closed: false, removal_safe: true });
  const moved = path.join(other, path.basename(stored.file));
  fs.renameSync(stored.file, moved);
  beat(other, wall);
  const next = h.create();
  const queried = () => calls.filter(pids => pids.includes(424242)).length;
  // 持ち主が15秒おきに印を新しくしている間は、何分たっても問い合わせない。
  for (let i = 0; i < 60; i++) {
    clock += 5_000; wall += 5_000;
    if (i % 3 === 0) beat(other, wall);
    await next.recover();
  }
  assert.equal(queried(), 0);
  assert.equal(fs.existsSync(moved), true, "生きている持ち主の記録は引き取らない");
  // 印が止まった（持ち主が終わり、同じpidを別のprocessが使っている）。60秒たったら開始時刻で照合し、記録を引き取る。
  alive[1].started_identity = "reused-pid";
  // 最後の印は10秒前。あと45秒（印から55秒）までは新しい。
  for (let i = 0; i < 9; i++) { clock += 5_000; wall += 5_000; await next.recover(); }
  assert.equal(queried(), 0, "印が新しい間（60秒）は問い合わせない");
  clock += 10_000; wall += 10_000; await next.recover();
  assert.equal(queried(), 1);
  assert.equal(fs.existsSync(moved), false);
  assert.equal(next.status("child").length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(other, "owner.json"), "utf8")).closed_reason, "pid_reused");
});

test("回収処理は、印の無い持ち主（前の版）を、覚えた時刻がずれていても1回にまとめて照合する", async (t) => {
  const calls = [];
  let clock = 0, wall = Date.parse("2026-10-12T01:00:00Z");
  const alive = [{ pid: process.pid, started_identity: "fixture-parent" }, { pid: 424242, started_identity: "a" }, { pid: 434343, started_identity: "b" }];
  const h = setup(t, { exists: () => true, now: () => clock, wall: () => wall,
    processes: (pids) => { calls.push([...pids].sort((x, y) => x - y)); return alive.filter(row => pids.includes(row.pid)); } });
  plantOwner(h.root, "424242-old-a", { pid: 424242, started_identity: "a", closed: false, removal_safe: true });
  const manager = h.create(); await manager.recover();
  const others = () => calls.filter(pids => !pids.includes(process.pid));
  assert.deepEqual(others(), [[424242]]);
  // 20秒後に、もう1つの持ち主が現れる。
  clock += 20_000; wall += 20_000;
  plantOwner(h.root, "434343-old-b", { pid: 434343, started_identity: "b", closed: false, removal_safe: true });
  await manager.recover();
  // 新しい持ち主を照合する回に、覚えている持ち主も照合し直して、時刻を揃える。
  assert.deepEqual(others(), [[424242], [424242, 434343]]);
  // この後は、2つを同じ回に照合する（60秒に1回。160秒で2回）。ずれたままだと、1分に2回ずつ起こす。
  for (let i = 0; i < 32; i++) { clock += 5_000; wall += 5_000; await manager.recover(); }
  assert.deepEqual(others(), [[424242], [424242, 434343], [424242, 434343], [424242, 434343]]);
});

test("持ち主は、自分の保存場所へ生きている印を付け、15秒ごとに新しくする。閉じた後は付けない", async (t) => {
  let clock = 0, wall = Date.parse("2026-10-12T01:00:00Z");
  const h = setup(t, { now: () => clock, wall: () => wall });
  const manager = h.create(); await manager.recover();
  const [own] = fs.readdirSync(path.join(h.root, "active"));
  const file = path.join(h.root, "active", own, "alive");
  const at = () => Math.round(fs.statSync(file).mtimeMs);
  assert.equal(at(), wall);
  const first = wall;
  clock += 10_000; wall += 10_000; await manager.recover();
  assert.equal(at(), first, "15秒たつまでは書き直さない");
  clock += 5_000; wall += 5_000; await manager.recover();
  assert.equal(at(), wall);
  // 配送の記録として引き取られない名前。
  assert.equal(file.endsWith(".json"), false);
  const second = wall;
  await manager.close();
  clock += 60_000; wall += 60_000; await manager.recover();
  assert.equal(fs.existsSync(file) ? at() : second, second);
});

test("回収処理は、自分で閉じた持ち主の保存場所を、記録を引き取った後に消す", async (t) => {
  const h = setup(t); const manager = h.create();
  await manager.request(parent()).before_send(boundary());
  await manager.close();
  assert.equal(ownerDirs(h.root).length, 1);
  const next = h.create(); await next.recover();
  assert.equal(next.status("child").length, 1);
  // 残るのは引き取った側の保存場所だけ。
  assert.equal(ownerDirs(h.root).length, 1);
  assert.equal(records(h.root).length, 1);
});

test("回収処理は、保存場所が消えると止まる旧版の持ち主が生きている間は、何も消さない", async (t) => {
  let oldVersionAlive = true;
  const h = setup(t, { exists: (pid) => pid === process.pid || (pid === 515151 && oldVersionAlive),
    processes: (pids) => [{ pid: process.pid, started_identity: "fixture-parent" },
      { pid: 515151, started_identity: "old-version-start" }].filter(row => pids.includes(row.pid)) });
  // 旧版のowner.jsonには印が無い。
  const old = plantOwner(h.root, "515151-old-version", { pid: 515151, started_identity: "old-version-start", closed: false });
  const gone = plantOwner(h.root, "424242-gone", { pid: 424242, started_identity: "gone-start", closed: false });
  const manager = h.create(); await manager.recover();
  assert.equal(fs.existsSync(gone), true);
  assert.equal(fs.existsSync(old), true);
  // 消せない間も、終了した持ち主は閉じておく（旧版に照会を続けさせない）。生きている旧版の持ち主には触れない。
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(gone, "owner.json"), "utf8")),
    { pid: 424242, started_identity: "gone-start", closed: true, closed_reason: "process_gone" });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(old, "owner.json"), "utf8")),
    { pid: 515151, started_identity: "old-version-start", closed: false });
  // 旧版の持ち主が終了したら、次の回で両方消す。
  oldVersionAlive = false; await manager.recover();
  assert.equal(fs.existsSync(gone), false);
  assert.equal(fs.existsSync(old), false);
});

test("回収処理は、印のある生きた持ち主が居ても、終了した持ち主の保存場所を消す", async (t) => {
  const h = setup(t, { exists: (pid) => pid === process.pid || pid === 515151,
    processes: (pids) => [{ pid: process.pid, started_identity: "fixture-parent" },
      { pid: 515151, started_identity: "current-version-start" }].filter(row => pids.includes(row.pid)) });
  const current = plantOwner(h.root, "515151-current", { pid: 515151, started_identity: "current-version-start", closed: false, removal_safe: true });
  const gone = plantOwner(h.root, "424242-gone", { pid: 424242, started_identity: "gone-start", closed: false });
  const manager = h.create(); await manager.recover();
  assert.equal(fs.existsSync(gone), false);
  assert.equal(fs.existsSync(current), true);
  // 自分の保存場所には、印を書いてある。
  const own = ownerDirs(h.root).find(name => name !== "515151-current");
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.root, "active", own, "owner.json"), "utf8")).removal_safe, true);
});

test("回収処理は、owner.jsonの無い保存場所を、作っている途中の間は残し、古くなったら消す", async (t) => {
  const h = setup(t, { exists: (pid) => pid === process.pid });
  const starting = plantOwner(h.root, "616161-starting", null);
  const gone = plantOwner(h.root, "424242-gone", { pid: 424242, started_identity: "gone-start", closed: false });
  const manager = h.create(); await manager.recover();
  // 作っている途中の持ち主は版が分からないので、その間は何も消さない。
  assert.equal(fs.existsSync(starting), true);
  assert.equal(fs.existsSync(gone), true);
  const past = new Date(Date.now() - 120_000);
  fs.utimesSync(starting, past, past);
  await manager.recover();
  assert.equal(fs.existsSync(starting), false);
  assert.equal(fs.existsSync(gone), false);
});

// 0.70.42: a child that can no longer complete its boundary ends the wait; one passing reading does not.
test("子がもう境界を終えられない（2回続けて同じ理由）時は待ちを終え、結果を取れなかったと届ける", async t => {
  // Readings: gone, alive, gone, gone -> ends only at the fourth.
  const sequence = ["child_vanished", null, "child_vanished"];
  let readings = 0;
  const h = setup(t, { childCheckMs: 10, childGone: () => { const at = readings++; return at < sequence.length ? sequence[at] : "child_vanished"; } });
  const manager = h.create(), request = manager.request(parent());
  await request.before_send(boundary("gone-child"));
  await until(() => readings >= 3);
  assert.equal(h.submitted.length, 0, "no two equal readings in a row yet");
  await until(() => h.submitted.length === 1);
  assert.ok(readings >= 4);
  assert.match(h.submitted[0].text, /AGENT_RESULT_UNAVAILABLE: PARENT_DELIVERY_CHILD_GONE: child_vanished/);
  assert.equal(records(h.root)[0].value.child_outcome, "error");
});
