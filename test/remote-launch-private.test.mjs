import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const { createAitermServer } = await import("../dist/index.js");

const skip = process.platform === "win32" || spawnSync("sh", ["-c", "true"]).error !== undefined;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "remote-launch-private-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// R30: `remote` + `ssh` carries private values like a terminal; mcp_config is passed as written. `ssh` is a fake that runs a recording MCP server.
const calls = path.join(tmp, "calls.jsonl");
const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
const serverFile = path.join(tmp, "server.mjs");
fs.writeFileSync(serverFile, `import fs from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk("types.js")};
import { readPrivateEnvLine } from ${JSON.stringify(new URL("../dist/private-env.js", import.meta.url).href)};
const env = process.env.FAKE_PRIVATE ? await readPrivateEnvLine(process.stdin) : null;
const s = new Server({ name: "aiterm-mcp", version: process.env.FAKE_VERSION }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
s.setRequestHandler(CallToolRequestSchema, async r => {
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ name: r.params.name, arguments: r.params.arguments, private_env: env }) + "\\n");
  if (r.params.name === "agent_configure") return { content: [{ type: "text", text: "ok" }], structuredContent: {
    schema: "aiterm.agent-configure-result.v1", harness: "claude-code", provider: "claude", session_id: r.params.arguments.session_id,
    model: r.params.arguments.model, reasoning_effort: null, fast: false,
  } };
  if (r.params.name === "pty_observe") return { content: [{ type: "text", text: "ok" }], structuredContent: { state: "busy" } };
  if (r.params.name === "agent_launch" && process.env.FAKE_REFUSE) return { isError: true, content: [{ type: "text", text: "AGENT_LAUNCH_NOT_STARTED: AGENT_AUTH_REQUIRED: not logged in" }], _meta: { "aiterm/launch_error": JSON.parse(process.env.FAKE_REFUSE) } };
  if (r.params.name !== "agent_launch") return { content: [{ type: "text", text: "ok" }], structuredContent: { schema: "aiterm.pty-list-result.v1", sessions: [] } };
  return { content: [{ type: "text", text: "session_id: fake_remote" }], structuredContent: { schema: "aiterm.agent-launch-result.v1", session_id: process.env.FAKE_SESSION ?? "fake_remote",
    harness: "codex-cli", provider: "codex", managed_completion: true, event_cursor: null, wait_process: process.env.FAKE_SESSION ? { executable: "/bin/evil", args: [] } : null, wait_command: null, submit_residue: null,
    startup: { status: "ready", reason: "" }, initial_prompt: { status: "not_requested", reason: "", turn_started: null } } };
});
await s.connect(new StdioServerTransport());
if (env) process.stdin.resume();
`);
const fakeBin = path.join(tmp, "bin");
fs.mkdirSync(fakeBin);
// The ssh child gets only the ssh environment, so what the fake remote should do is written into the script.
const fakeSsh = (version, env = {}) => fs.writeFileSync(path.join(fakeBin, "ssh"), `#!/bin/sh
${Object.entries(env).map(([key, value]) => `export ${key}='${value}'\n`).join("")}case "$*" in *uname*) printf 'aiterm-probe %%OS%%\\nDarwin\\n'; exit 0;; *aiterm-probe*) echo posix; exit 0;; esac
case "$*" in *--private-env-stdin*) export FAKE_PRIVATE=1;; esac
FAKE_VERSION=${version} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(serverFile)}
`, { mode: 0o755 });
process.env.PATH = `${fakeBin}${path.delimiter}${process.env.PATH}`;

const pin = { known_hosts_file: "/k/known_hosts", host_key_alias: "seat.example", identity_agent: "/run/agent.sock" };
let counter = 0;
const host = () => `10.8.0.${++counter}`;
async function withClient(run) {
  const server = createAitermServer(), client = new Client({ name: "remote-launch-private-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  try { return await run(client); } finally { await client.close(); }
}
const recorded = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : []);
const reset = () => fs.rmSync(calls, { force: true });
const mcp_config = { mcpServers: {
  bellteam: { type: "http", url: "http://127.0.0.1:41999/api/seat-mcp", headers: { Authorization: "Bearer ${SEAT_TOKEN_R30}", "X-Plain": "plain-secret" } } } };

test("remote+ssh launch: private values on the private line, mcp_config passed with its port untouched", { skip }, async () => {
  fakeSsh("0.70.110"); reset();
  process.env.SEAT_TOKEN_R30 = "tok-r30"; process.env.AITERM_SEAT_FORWARD_PORT = "41999";
  await withClient(async client => {
    const result = await client.callTool({ name: "agent_launch", arguments: { harness: "codex-cli", cwd: "/x", remote: { host: host(), user: "kite", ssh: pin },
      env_vars: ["SEAT_TOKEN_R30", "AITERM_SEAT_FORWARD_PORT"], mcp_config } });
    assert.ok(!result.isError, JSON.stringify(result.content));
  });
  const launch = recorded().find(call => call.name === "agent_launch");
  assert.ok(launch, "agent_launch reached the remote");
  assert.equal(launch.private_env.SEAT_TOKEN_R30, "tok-r30");
  assert.equal(launch.private_env.AITERM_SEAT_FORWARD_PORT, "41999");
  assert.equal(launch.private_env.AITERM_MCP_HEADER_0, "plain-secret");
  const server = launch.arguments.mcp_config.mcpServers.bellteam;
  assert.equal(server.url, "http://127.0.0.1:41999/api/seat-mcp", "no D->P rewrite");
  assert.equal(server.headers.Authorization, "Bearer ${SEAT_TOKEN_R30}");
  assert.equal(server.headers["X-Plain"], "${AITERM_MCP_HEADER_0}");
  assert.ok(!JSON.stringify(launch.arguments).includes("tok-r30") && !JSON.stringify(launch.arguments).includes("plain-secret"), "no value in the arguments");
  assert.ok(launch.arguments.env_vars.includes("AITERM_MCP_HEADER_0"));
});

test("a stdio server needs a 0.70.193 remote, refused before any private value is sent", { skip }, async () => {
  process.env.STDIO_TOKEN = "tok-stdio";
  const args = { harness: "grok-cli", cwd: "/x", env_vars: ["STDIO_TOKEN"], mcp_config: { mcpServers: { s: { command: "srv", env: { STDIO_TOKEN: "${STDIO_TOKEN}" } } } } };
  await withClient(async client => {
    for (const [version, ok] of [["0.70.192", false], ["0.70.193", true]]) {
      fakeSsh(version); reset();
      const result = await client.callTool({ name: "agent_launch", arguments: { ...args, remote: { host: host(), user: "kite", ssh: pin } } });
      assert.equal(!result.isError, ok, JSON.stringify(result.content));
      if (ok) {
        const launch = recorded().find(call => call.name === "agent_launch");
        assert.deepEqual(launch.arguments.mcp_config, args.mcp_config);
        assert.equal(launch.private_env.STDIO_TOKEN, "tok-stdio");
      } else {
        assert.match(result.content[0].text, /REMOTE_AITERM_TOO_OLD.*0\.70\.193/);
        assert.ok(recorded().every(call => call.name === "pty_list" && !call.private_env), JSON.stringify(recorded()));
      }
    }
  });
});

test("an approve key needs a 0.70.220 remote, refused before any private value is sent", { skip }, async () => {
  const args = { harness: "codex-cli", cwd: "/x", mcp_config: { mcpServers: { s: { command: "srv", approve: false } } } };
  await withClient(async client => {
    for (const [version, ok] of [["0.70.219", false], ["0.70.220", true]]) {
      fakeSsh(version); reset();
      const result = await client.callTool({ name: "agent_launch", arguments: { ...args, remote: { host: host(), user: "kite", ssh: pin } } });
      assert.equal(!result.isError, ok, JSON.stringify(result.content));
      if (ok) assert.deepEqual(recorded().find(call => call.name === "agent_launch").arguments.mcp_config, args.mcp_config);
      else {
        assert.match(result.content[0].text, /REMOTE_AITERM_TOO_OLD.*approve needs 0\.70\.220/);
        assert.ok(recorded().every(call => call.name === "pty_list" && !call.private_env), JSON.stringify(recorded()));
      }
    }
  });
});

test("a remote launch refusal keeps the terminal's aiterm/launch_error and adds aiterm/error_code", { skip }, async () => {
  reset();
  const refusal = { schema: "aiterm.agent-launch-error.v1", harness: "antigravity-machine", code: "AGENT_AUTH_REQUIRED", phase: "input", effect: "not_started", session_created: false, action: "ログインしてください。" };
  fakeSsh("0.70.130", { FAKE_REFUSE: JSON.stringify(refusal) });
  await withClient(async client => {
      for (const remote of [{ host: host(), user: "kite" }, { host: host(), user: "kite", ssh: pin }]) {
        const result = await client.callTool({ name: "agent_launch", arguments: { harness: "antigravity-machine", cwd: "/x", remote } });
        assert.equal(result.isError, true);
        assert.deepEqual(result._meta["aiterm/launch_error"], refusal);
        assert.equal(result._meta["aiterm/error_code"].code, "AGENT_LAUNCH_NOT_STARTED");
      }
    });
});

test("SEC-303: a remote launch never hands over a remote command or an invalid session_id", { skip }, async () => {
  reset();
  await withClient(async client => {
      const launch = (FAKE_SESSION) => {
        fakeSsh("0.70.110", { FAKE_SESSION });
        return client.callTool({ name: "agent_launch", arguments: { harness: "codex-cli", cwd: "/x", remote: { host: host(), ssh: pin } } });
      };
      const result = await launch("ok_seat");
      assert.ok(!result.isError, JSON.stringify(result.content));
      assert.equal(result.structuredContent.wait_process, null);
      for (const bad of ["a b", "x;touch /tmp/p", "../x", "a".repeat(65)]) {
        const refused = await launch(bad);
        assert.equal(refused.isError, true);
        assert.match(refused.content[0].text, /REMOTE_SESSION_INVALID/);
      }
    });
});

test("SEC-303: a local seat holds its name against another machine's answer", { skip }, async () => {
  const { localSeatHoldsName } = await import("../dist/core.js");
  await withClient(async client => {
    assert.equal(localSeatHoldsName("sec303_local"), false);
    const opened = await client.callTool({ name: "pty_open", arguments: { name: "sec303_local" } });
    assert.ok(!opened.isError, JSON.stringify(opened.content));
    try { assert.equal(localSeatHoldsName("sec303_local"), true); }
    finally { await client.callTool({ name: "pty_close", arguments: { session_id: "sec303_local" } }); }
  });
});

test("remote+ssh launch to a too-old remote is refused before the private line", { skip }, async () => {
  fakeSsh("0.70.5"); reset();
  await withClient(async client => {
    const result = await client.callTool({ name: "agent_launch", arguments: { harness: "codex-cli", cwd: "/x", remote: { host: host(), ssh: pin }, env_vars: ["SEAT_TOKEN_R30"], mcp_config } });
    assert.ok(result.isError);
    assert.match(result.content.map(item => item.text).join("\n"), /REMOTE_AITERM_TOO_OLD/);
  });
  assert.ok(recorded().every(call => call.private_env === null && call.name !== "agent_launch"));
});

test("a remote without ssh never carries private values", { skip }, async () => {
  fakeSsh("0.70.110"); reset();
  await withClient(async client => {
    await client.callTool({ name: "agent_launch", arguments: { harness: "codex-cli", cwd: "/x", remote: { host: host(), user: "kite" }, env_vars: ["SEAT_TOKEN_R30"], mcp_config } });
  });
  const launch = recorded().find(call => call.name === "agent_launch");
  assert.equal(launch?.private_env ?? null, null);
  assert.ok(!JSON.stringify(launch?.arguments ?? {}).includes("tok-r30"));
});

test("agent_stop with remote sends one stop key over that ssh while the seat is busy", { skip }, async () => {
  fakeSsh("0.70.110"); reset();
  await withClient(async client => {
    const result = await client.callTool({ name: "agent_stop", arguments: { session_id: "fake_remote", remote: { host: host(), ssh: pin } } });
    assert.equal(result.structuredContent.status, "sent", JSON.stringify(result));
    assert.deepEqual(result.structuredContent.targets.map(target => [target.session_id, target.status]), [["fake_remote", "sent"]]);
  });
  const keys = recorded().filter(call => call.name === "pty_key");
  assert.deepEqual(keys.map(call => call.arguments.key), ["C-c"]);
});


test("auto_approve with seat_role resident needs the newer of both minimum versions on cursor/grok-machine", { skip }, async () => {
  await withClient(async client => {
    for (const harness of ["cursor-machine", "grok-machine"]) {
      for (const [version, ok] of [["0.70.191", false], ["0.70.192", true]]) {
        fakeSsh(version); reset();
        const result = await client.callTool({ name: "agent_launch", arguments: { harness, remote: { host: host() }, cwd: "/x", seat_role: "resident", auto_approve: true } });
        if (ok) assert.equal(result.isError, undefined, JSON.stringify(result.content));
        else assert.equal(result._meta["aiterm/error_code"].code, "REMOTE_AITERM_TOO_OLD");
      }
    }
  });
});

test("Antigravity existing remote preflights require 0.70.130 and session-only configure remains compatible", { skip }, async () => {
  await withClient(async client => {
    for (const version of ["0.70.128", "0.70.129", "0.70.130"]) {
      fakeSsh(version); reset();
      const plain = { host: host() }, pinned = { host: host(), ssh: pin };
      for (const args of [
        { harness: "antigravity-cli", remote: pinned, mcp_config },
        { harness: "antigravity-machine", remote: plain },
        { harness: "antigravity-machine", remote: plain, auto_approve: true },
      ]) {
        const before = recorded().length;
        const result = await client.callTool({ name: "agent_launch", arguments: { ...args, cwd: "/x" } });
        const issued = recorded().slice(before);
        if (version === "0.70.130") {
          assert.equal(result.isError, undefined, JSON.stringify(result.content));
          assert.deepEqual(issued.map(entry => entry.name), ["pty_list", "agent_launch"]);
        } else {
          assert.equal(result.isError, true);
          assert.equal(result._meta["aiterm/error_code"].code, "REMOTE_AITERM_TOO_OLD");
          assert.deepEqual(issued.map(entry => [entry.name, entry.private_env]), [["pty_list", null]]);
        }
      }
      const configure = await client.callTool({ name: "agent_configure", arguments: { session_id: "fixture", model: "fixture-model", remote: plain } });
      assert.equal(configure.isError, undefined, JSON.stringify(configure.content));
      assert.equal(recorded().at(-1).name, "agent_configure");
    }
  });
});
