import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { acceptRemote, callRemoteTool, classifyRemoteShell, remoteInputSchema, remoteServerCommand, remoteShell, remoteWaitCommand, followFlagFor, sshInvocation, observeRemoteAgentDone, remoteWaitProcess } from "../dist/remote.js";
import * as remoteContract from "../dist/remote-contract.js";
import { TelemetryOwnedError } from "../dist/errors.js";
import { ParentDeliveryManager, deliveryKey } from "../dist/parent-delivery.js";

const parent = { thread_id: "11111111-2222-4333-8444-555555555551", codex_home: path.join(os.tmpdir(), "親のCodex") };

// SSH共有ソケットの領域は、state rootごとに/tmpの直下へ作られる（remote.tsのcontrolPath）。この試験processの分は終わりに消す。
after(() => {
  if (process.platform === "win32") return;
  const control = sshInvocation({ host: "127.0.0.1" }, "true").args.find((arg) => arg.startsWith("ControlPath="));
  fs.rmSync(path.dirname(control.slice("ControlPath=".length)), { recursive: true, force: true });
});

test("接続先はoptionとして解釈される形と改行入りのsshオプションを受け付けない", () => {
  assert.equal(remoteInputSchema, remoteContract.remoteInputSchema);
  assert.equal(remoteInputSchema.safeParse({ host: "rabbit" }).success, true);
  assert.equal(remoteInputSchema.safeParse({ host: "-oProxyCommand=sh" }).success, false);
  assert.equal(remoteInputSchema.safeParse({ host: "rabbit", ssh_options: ["ProxyJump=main-server"] }).success, true);
  assert.equal(remoteInputSchema.safeParse({ host: "rabbit", ssh_options: ["ConnectTimeout=10", "ServerAliveInterval=30", "StrictHostKeyChecking=yes"] }).success, true);
  assert.equal(remoteInputSchema.safeParse({ host: "rabbit", ssh_options: ["Port=22\nProxyCommand=sh"] }).success, false);
  assert.equal(remoteInputSchema.safeParse({ host: "rabbit", passphrase: "a", passphrase_env: "B" }).success, false);
  for (const dangerous of [
    "ProxyCommand=touch /tmp/pwn",
    "proxycommand=sh -c id",
    "LocalCommand=id",
    "PermitLocalCommand=yes",
    "KnownHostsCommand=/bin/sh",
    "Include=/tmp/evil.conf",
    "Match=all",
    "PKCS11Provider=/tmp/evil.so",
    "SecurityKeyProvider=/tmp/evil.so",
    "RemoteCommand=id",
    "ControlPath=/tmp/hijack",
    "ControlMaster=yes",
  ]) {
    assert.equal(remoteInputSchema.safeParse({ host: "rabbit", ssh_options: [dangerous] }).success, false, `schema must reject ${dangerous}`);
    assert.throws(() => sshInvocation({ host: "rabbit", ssh_options: [dangerous] }, "true"), /REMOTE_SSH_OPTION_FORBIDDEN/, `sshInvocation must reject ${dangerous}`);
  }
});

test("ProxyJump・User・HostName・HostKeyAliasの値はshellの特殊文字を受け付けない", () => {
  for (const ok of [
    "ProxyJump=main-server",
    "ProxyJump=kite@main-server:2222",
    "ProxyJump=a.example.com,kite@b.example.com:22",
    "ProxyJump=ssh://kite@main-server:2222",
    "ProxyJump=[2001:db8::1]:22",
    "ProxyJump=none",
    "User=kite",
    "User=DOMAIN\\kite",
    "HostName=rabbit.example.com",
    "HostName=192.168.1.10",
    "HostKeyAlias=rabbit",
  ]) {
    assert.equal(remoteInputSchema.safeParse({ host: "rabbit", ssh_options: [ok] }).success, true, `schema must accept ${ok}`);
    assert.doesNotThrow(() => sshInvocation({ host: "rabbit", ssh_options: [ok] }, "true"), `sshInvocation must accept ${ok}`);
  }
  for (const dangerous of [
    "ProxyJump=a;touch${IFS}/tmp/pwn",
    "ProxyJump=a$(id)",
    "ProxyJump=a`id`",
    "ProxyJump=a|id",
    "ProxyJump=a&id",
    "ProxyJump=main-server,b;id",
    "ProxyJump=-oProxyCommand=id",
    "ProxyJump=x'y@main-server",
    "ProxyJump=main server",
    "User=kite;id",
    "User=$(id)",
    "User=-oProxyCommand=id",
    "HostName=rabbit;id",
    "HostName=-oProxyCommand=id",
    "HostKeyAlias=a b",
  ]) {
    assert.equal(remoteInputSchema.safeParse({ host: "rabbit", ssh_options: [dangerous] }).success, false, `schema must reject ${dangerous}`);
    assert.throws(() => sshInvocation({ host: "rabbit", ssh_options: [dangerous] }, "true"), /REMOTE_SSH_OPTION_FORBIDDEN/, `sshInvocation must reject ${dangerous}`);
  }
});

test("sshInvocationはPermitLocalCommand=noとProxyCommand=noneを先勝ちで付与しつつProxyJumpを維持する", () => {
  const plain = sshInvocation({ host: "rabbit", ssh_options: ["ConnectTimeout=10"] }, "true").args;
  const permitIdx = plain.indexOf("PermitLocalCommand=no");
  const proxyNoneIdx = plain.indexOf("ProxyCommand=none");
  const userIdx = plain.indexOf("ConnectTimeout=10");
  assert.ok(permitIdx > 0 && proxyNoneIdx > 0 && userIdx > 0);
  assert.ok(permitIdx < userIdx, "PermitLocalCommand=no must precede user ssh_options");
  assert.ok(proxyNoneIdx < userIdx, "ProxyCommand=none must precede user ssh_options when ProxyJump is absent");

  const jumped = sshInvocation({ host: "rabbit", ssh_options: ["ProxyJump=main-server"] }, "true").args;
  const jumpPermitIdx = jumped.indexOf("PermitLocalCommand=no");
  const jumpIdx = jumped.indexOf("ProxyJump=main-server");
  const jumpProxyNoneIdx = jumped.indexOf("ProxyCommand=none");
  assert.ok(jumpPermitIdx > 0 && jumpIdx > 0 && jumpProxyNoneIdx > 0);
  assert.ok(jumpPermitIdx < jumpIdx, "PermitLocalCommand=no must precede ProxyJump");
  assert.ok(jumpIdx < jumpProxyNoneIdx, "ProxyJump must precede ProxyCommand=none so OpenSSH keeps ProxyJump active");
});

test("パスフレーズが無ければBatchModeで止め、接続名の前で引数を区切る", () => {
  const { args, env } = sshInvocation({ host: "rabbit", user: "kite", port: 2222, identity_file: "/k/id" }, "true");
  assert.ok(args.includes("BatchMode=yes"));
  assert.deepEqual(args.slice(-3), ["--", "rabbit", "true"]);
  assert.ok(args.join(" ").includes("-l kite -p 2222 -i /k/id"));
  assert.equal(env.AITERM_SSH_PASSPHRASE, undefined);
});

for (const long of [false, true]) {
  test(`${long ? "長い" : "通常の"}TMPDIRでもSSH共有ソケットと作成時の一時名をbindできる`, { skip: process.platform === "win32" }, async (t) => {
    const root = fs.mkdtempSync("/tmp/aiterm-control-test-");
    const tmp = long ? path.join(root, ...Array(10).fill("長い一時領域")) : root;
    fs.mkdirSync(tmp, { recursive: true });
    const saved = { TMPDIR: process.env.TMPDIR, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, AITERM_STATE_BASE: process.env.AITERM_STATE_BASE, HOME: process.env.HOME };
    process.env.TMPDIR = tmp;
    process.env.HOME = path.join(root, "no-home"); // no durable home: the state root falls back to TMPDIR
    delete process.env.XDG_RUNTIME_DIR;
    delete process.env.AITERM_STATE_BASE;
    let dir;
    t.after(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    });
    const target = { host: "127.0.0.1" };
    const invocation = sshInvocation(target, "true");
    const control = invocation.args.find((arg) => arg.startsWith("ControlPath=")).slice("ControlPath=".length);
    dir = path.dirname(control);
    const temporary = control.replace("%C", "a".repeat(40)) + "." + "b".repeat(16);
    assert.ok(Buffer.byteLength(temporary) < 104, "OpenSSHの一時suffixを含めてmacOSの制限に収まる");
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.ok(invocation.args.includes("ControlMaster=auto"));
    assert.ok(invocation.args.includes("ControlPersist=600"));
    assert.equal(sshInvocation(target, "another command").args.find((arg) => arg.startsWith("ControlPath=")), `ControlPath=${control}`);
    const other = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import {sshInvocation} from ${JSON.stringify(new URL("../dist/remote.js", import.meta.url).href)}; process.stdout.write(sshInvocation({host:'127.0.0.1'},'true').args.find(a=>a.startsWith('ControlPath=')));`],
      { env: process.env, encoding: "utf8" });
    assert.equal(other.status, 0, other.stderr);
    assert.equal(other.stdout, `ControlPath=${control}`, "別processも同じ共有接続を使う");
    const ssh = spawnSync("ssh", ["-O", "check", ...invocation.args], { env: invocation.env, encoding: "utf8", timeout: 5000 });
    assert.equal(ssh.error, undefined);
    assert.match(ssh.stderr, /Control socket connect/);
    assert.doesNotMatch(ssh.stderr, /too long/);
    const socket = createServer();
    await new Promise((resolve, reject) => { socket.once("error", reject); socket.listen(temporary, resolve); });
    await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
    assert.equal(fs.existsSync(temporary), false, "閉じたソケットの残骸を残さない");
    process.env.XDG_RUNTIME_DIR = root;
    const alternate = sshInvocation(target, "true").args.find((arg) => arg.startsWith("ControlPath="));
    if (long) {
      assert.notEqual(alternate, `ControlPath=${control}`, "異なるstate rootの接続を共有しない");
      fs.rmSync(path.dirname(alternate.slice("ControlPath=".length)), { recursive: true, force: true });
    } else {
      assert.equal(alternate, `ControlPath=${control}`, "同じstate rootなら環境変数の選び方によらず共有する");
    }
    fs.chmodSync(dir, 0o777);
    process.env.XDG_RUNTIME_DIR = tmp;
    assert.throws(() => sshInvocation(target, "true"), /REMOTE_CONTROL_DIR_INVALID/);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o777, "既存領域の権限を勝手に修復しない");
    fs.rmSync(dir, { recursive: true });
    fs.symlinkSync(root, dir);
    assert.throws(() => sshInvocation(target, "true"), /REMOTE_CONTROL_DIR_INVALID/);
    fs.unlinkSync(dir);
  });
}

test("平文のパスフレーズは記録用の接続情報から外し、askpass経由でsshにだけ渡す", { skip: process.platform === "win32" }, async (t) => {
  fakeSsh(t, "echo aiterm-probe %OS%");
  const target = acceptRemote({ host: "askpass-host", passphrase: "秘密の合言葉" });
  assert.deepEqual(target, { host: "askpass-host" });
  const { args, env } = sshInvocation(target, "true");
  assert.equal(args.includes("BatchMode=yes"), false);
  assert.equal(env.AITERM_SSH_PASSPHRASE, "秘密の合言葉");
  assert.equal(env.SSH_ASKPASS_REQUIRE, "force");
  assert.equal(fs.readFileSync(env.SSH_ASKPASS, "utf8").includes("秘密の合言葉"), false);
  for (const option of ["PasswordAuthentication=no", "KbdInteractiveAuthentication=no"]) assert.ok(args.includes(option), option);
  const ask = (prompt) => spawnSync(env.SSH_ASKPASS, [prompt], { env, encoding: "utf8" });
  assert.equal(ask("Enter passphrase for key '/home/u/.ssh/id_ed25519': ").stdout, "秘密の合言葉\n");
  // A host that refuses the key and asks for a password gets nothing.
  for (const prompt of ["u@h's password: ", "(u@h) Enter passphrase for key: ", "Are you sure you want to continue connecting (yes/no/[fingerprint])? "]) {
    const refused = ask(prompt);
    assert.equal(refused.status, 1, prompt);
    assert.equal(refused.stdout, "", prompt);
  }
  // 親が別processで起動する完了待ちにはパスフレーズを載せない。
  const waiter = await remoteWaitProcess(target, "t1", 0);
  assert.ok(waiter.args.includes("BatchMode=yes"));
  assert.equal(waiter.args.find((arg) => arg.startsWith("ControlPath=")), args.find((arg) => arg.startsWith("ControlPath=")));
});

test("接続先のshellを、cmd・PowerShell・POSIX系の展開の違いで見分ける", () => {
  assert.equal(classifyRemoteShell("aiterm-probe Windows_NT $PSHOME\r\n"), "cmd");
  assert.equal(classifyRemoteShell("aiterm-probe\r\n%OS%\r\nC:\\Program Files\\PowerShell\\7\r\n"), "powershell");
  assert.equal(classifyRemoteShell("aiterm-probe %OS%\n"), "posix");
  // cshは未定義変数で何も出さずに終わる。Windowsの印が無ければPOSIX系として扱う。
  assert.equal(classifyRemoteShell(""), "posix");
});

test("POSIX系ではログインshellからPATHだけを受け取り、処理は/bin/shで行う", () => {
  const command = remoteServerCommand("posix");
  assert.match(command, /^\/bin\/sh -c '/);
  assert.match(command, /-lc env/);
  assert.match(command, /exec aiterm-mcp'$/);
  assert.equal(command.slice("/bin/sh -c '".length, -1).includes("'"), false, "単引用符の中に単引用符を入れない");
  assert.equal(remoteServerCommand("powershell"), "aiterm-mcp");
  assert.equal(remoteServerCommand("cmd"), "aiterm-mcp");
});

test("完了待ちはPATHに無いaiterm-waitも同じpackageから探し、不正なsession名を埋め込まない", () => {
  const command = remoteWaitCommand("posix", "t1", 3, null, 600);
  assert.match(command, /command -v aiterm-wait/);
  assert.match(command, /aiterm-wait-cli\.js/);
  assert.match(command, /--session t1 --timeout 600 --cursor 3/);
  assert.equal(remoteWaitCommand("powershell", "t1", 3, null, 600), "aiterm-wait --session t1 --timeout 600 --cursor 3");
  assert.throws(() => remoteWaitCommand("posix", "t1;rm", 0, null, 1), /REMOTE_SESSION_INVALID/);
  assert.equal(remoteWaitCommand("powershell", "t1", 3, null, 600, undefined, false, "0123456789abcdef"), "aiterm-wait --session t1 --timeout 600 --cursor 3 --input-ref 0123456789abcdef");
  assert.match(remoteWaitCommand("powershell", "t1", 3, null, 600, undefined, true, "0123456789abcdef"), /'--input-ref' '0123456789abcdef'/);
  // A terminal older than 0.70.105 does not know the new name: the flag follows the terminal's version (0.70.107).
  assert.equal(followFlagFor("0.70.105"), "--input-ref");
  assert.equal(followFlagFor("0.70.106"), "--input-ref");
  for (const old of ["0.70.104", "0.70.18", "", null, undefined]) assert.equal(followFlagFor(old), "--steer", String(old));
  assert.equal(remoteWaitCommand("powershell", "t1", 3, null, 600, undefined, false, "0123456789abcdef", followFlagFor("0.70.98")), "aiterm-wait --session t1 --timeout 600 --cursor 3 --steer 0123456789abcdef");
  assert.throws(() => remoteWaitCommand("posix", "t1", 3, null, 600, undefined, false, "x; rm"), /REMOTE_STEER_INVALID/);
});

function fakeSsh(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-fake-ssh-"));
  fs.writeFileSync(path.join(dir, "ssh"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${saved}`;
  t.after(() => { process.env.PATH = saved; fs.rmSync(dir, { recursive: true, force: true }); });
}

test("現地のaiterm-waitのreceiptをそのまま観測結果として返す", { skip: process.platform === "win32" }, async (t) => {
  const receipt = { schema: "aiterm.agent-wait-result.v1", session_id: "t1", launch_id: "a".repeat(32), vendor: "codex", harness: "codex-cli",
    outcome: "done", operation_id: null, vendor_session_id: "v", turn_id: "turn-1", malformed_events: 0, at: null, rate_limit: null, error: null };
  fakeSsh(t, `echo '${JSON.stringify(receipt)}'; exit 0`);
  const observed = await observeRemoteAgentDone({ host: "rabbit" }, "t1", { cursor: 0, timeout: 5 });
  assert.equal(observed.outcome, "done");
  assert.equal(observed.turn_id, "turn-1");
});

test("中継は要求の_metaを現地へそのまま渡し、現地resultの_metaを変えずに返す", { skip: process.platform === "win32" }, async (t) => {
  // Fake remote Aiterm: an stdio MCP server that echoes the request _meta back as the result _meta.
  const server = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-fake-remote-")), "server.mjs");
  t.after(() => fs.rmSync(path.dirname(server), { recursive: true, force: true }));
  const issued = path.join(path.dirname(server), "issued");
  const sdk = (name) => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
  fs.writeFileSync(server, `import { appendFileSync } from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: "0.70.124" }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
s.setRequestHandler(CallToolRequestSchema, async (r) => {
  appendFileSync(${JSON.stringify(issued)}, r.params.name + "\\n");
  return { content: [{ type: "text", text: "ok" }], _meta: { echoed: r.params._meta ?? null, "aiterm/steer": { id: "s1" } } };
});
await s.connect(new StdioServerTransport());
`);
  fakeSsh(t, `case "$*" in *aiterm-probe*) echo posix; exit 0;; esac\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(server)}`);
  const meta = { "aiterm/caller": "BellTeam", interim_after: 7, progressToken: 3 };
  const target = { host: "meta-relay-for-test" };
  await assert.rejects(
    callRemoteTool(target, "stream_send", { session_id: "t1", expected_launch_id: "a".repeat(32) }, 10_000, undefined, meta, "0.70.125"),
    { refusalCode: "REMOTE_AITERM_TOO_OLD" },
  );
  assert.equal(fs.existsSync(issued), false);
  const result = await callRemoteTool(target, "pty_observe", { session_id: "t1" }, 10_000, undefined, meta, "0.70.124");
  // progressToken is this hop's own; everything else arrives unchanged.
  assert.deepEqual(result._meta, { echoed: { "aiterm/caller": "BellTeam", interim_after: 7 }, "aiterm/steer": { id: "s1" } });
  assert.equal(result.remote_version, "0.70.124");
  assert.equal(fs.readFileSync(issued, "utf8"), "pty_observe\n");
});

test("現地のaiterm-waitが失敗を返したら、つなぎ直さずに理由付きで失敗する", { skip: process.platform === "win32" }, async (t) => {
  fakeSsh(t, `echo '{"ok":false,"code":"AITERM_WAIT_FAILED","message":"agent session が見つかりません"}'; exit 1`);
  await assert.rejects(observeRemoteAgentDone({ host: "rabbit" }, "t1", { cursor: 0, timeout: 5 }), /REMOTE_WAIT_FAILED.*見つかりません/);
});

// 実行時エラーとして記録するのはTelemetryOwnedErrorだけ（errors.tsのtelemetryOwnedFailure）。通信の失敗と取消は、
// 呼んだ側へ理由を返すだけにする（ADR 0102）。
test("別端末へつながらない時と観測を止めた時は理由を返すだけで、実行時エラーとして記録しない", { skip: process.platform === "win32" }, async (t) => {
  fakeSsh(t, `echo 'ssh: connect to host away port 22: Network is unreachable' >&2; exit 255`);
  await assert.rejects(remoteShell({ host: "away-for-test" }), (error) => {
    assert.match(error.message, /REMOTE_CONNECT_FAILED.*Network is unreachable/);
    assert.equal(error instanceof TelemetryOwnedError, false);
    return true;
  });
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(observeRemoteAgentDone({ host: "rabbit" }, "t1", { cursor: 0, timeout: 5, signal: stopped.signal }), (error) => {
    assert.match(error.message, /REMOTE_OBSERVE_ABORTED/);
    assert.equal(error instanceof TelemetryOwnedError, false);
    return true;
  });
});

test("別端末の子は接続先ごとに予約し、観測と回答回収へ接続情報を渡す", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-remote-delivery-"));
  const calls = [];
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const remote = { host: "rabbit" };
  const b = { session_id: "t1", launch_id: "b".repeat(32), vendor: "codex", harness: "codex-cli", event_cursor: 0, operation_id: null, remote };
  const observation = { schema: "aiterm.agent-wait-result.v1", ...b, remote: undefined, outcome: "done", vendor_session_id: "v", turn_id: "turn-1",
    malformed_events: 0, at: null, rate_limit: null, error: null };
  const submitted = [];
  const manager = new ParentDeliveryManager({ root, dependencies: {
    processes: () => [{ pid: process.pid, started_identity: "fixture" }],
    verify: async () => {},
    observe: async (session, options) => {
      calls.push({ kind: "observe", session, remote: options.remote, timeout: options.timeout });
      if (options.timeout === 0) return { ...observation, outcome: "running", turn_id: null };
      return done;
    },
    answer: async (session, options) => { calls.push({ kind: "answer", session, remote: options.remote }); return { text: "rabbit" }; },
    submit: async (target, id, text) => { submitted.push(text); return { queued_submission_id: null }; },
  } });
  t.after(async () => { await manager.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await manager.request(parent).before_send(b);
  const key = deliveryKey("t1", remote);
  assert.notEqual(key, "t1");
  assert.ok(fs.existsSync(path.join(root, "claims", `${key}.json`)));
  assert.equal(manager.status("t1").length, 0, "この端末の同名sessionとは混ぜない");
  resolveDone(observation);
  const end = Date.now() + 3000;
  while (manager.status(key)[0]?.state !== "submitted") {
    if (Date.now() > end) throw new Error("配送が完了しませんでした");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.deepEqual(calls.filter((call) => call.kind !== "observe" || call.timeout !== 0).map((call) => [call.kind, call.session, call.remote?.host]),
    [["observe", "t1", "rabbit"], ["answer", "t1", "rabbit"]]);
  assert.match(submitted[0], /rabbit$/);
});

test("別端末の記録は旧版が読む保存場所へ置かない", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-remote-root-"));
  const saved = process.env.XDG_RUNTIME_DIR;
  const savedBase = process.env.AITERM_STATE_BASE;
  delete process.env.AITERM_STATE_BASE;
  process.env.XDG_RUNTIME_DIR = dir;
  const manager = new ParentDeliveryManager({ parent_kind: "claude", remote: true,
    dependencies: { processes: () => [{ pid: process.pid, started_identity: "fixture" }] } });
  t.after(async () => {
    await manager.close();
    if (saved === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = saved;
    if (savedBase === undefined) delete process.env.AITERM_STATE_BASE; else process.env.AITERM_STATE_BASE = savedBase;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const stateRoot = fs.readdirSync(dir).map((name) => path.join(dir, name)).find((name) => fs.existsSync(path.join(name, "agents")));
  assert.ok(fs.existsSync(path.join(stateRoot, "remote-claude-parent-deliveries", "active")));
  assert.equal(fs.existsSync(path.join(stateRoot, "claude-parent-deliveries")), false);
});
