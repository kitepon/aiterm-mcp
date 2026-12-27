import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { parseCallerMcp, assertCallerEnv, applyCallerPrecedence, mergeResumeCallerServers } = await import("../dist/harnesses/caller-mcp.js");
const codex = await import("../dist/harnesses/codex.js");
const { grokCallerAgentDefinition } = await import("../dist/harnesses/grok.js");
const { grokAcpCallerMcpServers } = await import("../dist/harnesses/grok-machine.js");
const { cursorCallerMcpJson } = await import("../dist/harnesses/cursor.js");
const { antigravityCallerMcpJson } = await import("../dist/harnesses/antigravity.js");
const { resolveAcpMcpServers } = await import("../dist/acp-machine-host.js");
const { extractMcpHeaders } = await import("../dist/remote-terminal.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "caller-stdio-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const local = { command: "/bin/srv", args: ["--x"], env: { TOKEN: "${TOKEN}", MODE: "plain" } };
const mcp = { mcpServers: { local } };
const valueOf = name => ({ TOKEN: "s3cret" })[name];

test("stdio shape: one transport per entry, ${NAME} only as a same-name env value, no cwd", () => {
  assert.deepEqual(parseCallerMcp({ mcpServers: { s: { command: "x" } } }, "CODEX"), [{ transport: "stdio", name: "s", command: "x", args: [], env: {}, replace: false }]);
  for (const bad of [
    { command: "x", url: "http://127.0.0.1/" }, {}, { command: "x", headers: {} }, { url: "http://127.0.0.1/", args: [] }, { url: "http://127.0.0.1/", env: {} },
    { command: "x", type: "http" }, { url: "http://127.0.0.1/", type: "stdio" }, { command: "" }, { command: 1 }, { command: "x", args: "a" }, { command: "x", args: [1] },
    { command: "x", env: [] }, { command: "x", env: { "a-b": "v" } }, { command: "x", env: { A: 1 } }, { command: "x", env: { A: "${B}" } },
    { command: "x", env: { A: "pre-${A}" } }, { command: "${A}" }, { command: "x", args: ["--t=${A}"] }, { command: "x", cwd: "/tmp" }, { command: "x", replace: "yes" },
  ]) assert.throws(() => parseCallerMcp({ mcpServers: { s: bad } }, "CODEX"), /^Error: CODEX_MCP_CONFIG_UNSUPPORTED: /, JSON.stringify(bad));
});

test("a stdio env reference without a non-empty value is refused, on Codex too", () => {
  for (const value of [undefined, ""]) assert.throws(() => assertCallerEnv("GROK", parseCallerMcp(mcp, "GROK"), () => value), /GROK_MCP_ENV_UNAVAILABLE: env 'TOKEN'/);
  assert.throws(() => codex.assertCodexStdioEnv(mcp, () => undefined, true), /CODEX_MCP_ENV_UNAVAILABLE/);
  assert.doesNotThrow(() => codex.assertCodexStdioEnv(mcp, valueOf));
  assert.doesNotThrow(() => codex.assertCodexStdioEnv({ mcpServers: { s: { command: "x", env: { AITERM_SESSION_ID: "${AITERM_SESSION_ID}" } } } }, () => undefined, true));
  assert.doesNotThrow(() => codex.assertCodexStdioEnv({ mcpServers: { h: { url: "http://127.0.0.1/", headers: { A: "${NONE}" } } } }, () => undefined), "http headers keep Codex's earlier rule");
});

test("each harness gets its own stdio form", () => {
  const servers = parseCallerMcp(mcp, "GROK");
  assert.deepEqual(codex.codexMcpOverrides(mcp), ['mcp_servers.local={command="/bin/srv",args=["--x"],env={"MODE"="plain"},env_vars=["TOKEN"],enabled=true,disabled_tools=[]}']);
  assert.match(codex.codexMcpOverrides({ mcpServers: { s: { command: "x" } } })[0], /args=\[\],env=\{\},env_vars=\[\]/);

  const definition = grokCallerAgentDefinition(servers, valueOf);
  const entries = JSON.parse(/^mcpServers: (\[.*\])$/m.exec(definition)[1]);
  assert.deepEqual(entries, [{ name: "local", command: "/bin/srv", args: ["--x"], env: { TOKEN: "s3cret", MODE: "plain" } }]);
  const file = path.join(tmp, "agent.md");
  fs.writeFileSync(file, definition);
  const acp = [{ name: "local", command: "/bin/srv", args: ["--x"], env: [{ name: "TOKEN", value: "s3cret" }, { name: "MODE", value: "plain" }] }];
  assert.deepEqual(grokAcpCallerMcpServers({ grok_caller_mcp_file: file }), acp);
  assert.deepEqual(resolveAcpMcpServers([{ ...acp[0], extra: 1 }], {}), acp, "session/new and session/load take exactly these keys");

  assert.deepEqual(cursorCallerMcpJson(servers).mcpServers.local, { command: "/bin/srv", args: ["--x"], env: { TOKEN: "${env:TOKEN}", MODE: "plain" } });
  assert.deepEqual(antigravityCallerMcpJson(servers, valueOf).mcpServers.local, { command: "/bin/srv", args: ["--x"], env: { TOKEN: "s3cret", MODE: "plain" } });
  assert.deepEqual(extractMcpHeaders(mcp), { config: mcp, env: {} }, "stdio env never becomes a forwarded header");
});

test("Codex: a caller entry with replace over the user's stdio or http table", () => {
  const home = path.join(tmp, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "config.toml"), ["[mcp_servers.s]", 'command = "/u"', "[mcp_servers.h]", 'url = "http://127.0.0.1/"', ""].join("\n"));
  const user = codex.codexUserServers(home);
  const config = { mcpServers: { s: { command: "/c", replace: true }, h: { command: "/c", replace: true } } };
  const applied = applyCallerPrecedence(config, new Set(["s", "h"]), new Set(["h"]));
  assert.deepEqual([applied.precedence, Object.keys(applied.config.mcpServers)], [{ dropped: ["h"], replaced: ["s"] }, ["s"]]);
  // argv (launch and resume read the same saved file): cwd over a user stdio table; nothing over an http one that appeared later.
  assert.deepEqual(codex.codexMcpOverrides(config, user, "/seat"), ['mcp_servers.s={command="/c",args=[],env={},env_vars=[],cwd="/seat",enabled=true,disabled_tools=[]}']);
  const meta = { kind: "codex", aiterm_session: "s", launch_id: "a".repeat(32), hook_route: "isolated", cwd: tmp, codex_home: home, codex_caller_mcp_file: path.join(tmp, "m.json"),
    vendor_session_id: "11111111-2222-4333-8444-555555555555" };
  fs.writeFileSync(meta.codex_caller_mcp_file, JSON.stringify(config));
  for (const argv of [codex.codexAgentArgv("codex", null, null, null, meta), codex.codexResumeArgv("codex", null, null, meta, tmp)])
    assert.deepEqual(argv.filter(arg => arg.startsWith("mcp_servers.")), codex.codexMcpOverrides(config, user, tmp));
});

test("Claude and Codex resume: every row of the server rule", () => {
  const a = { url: "http://127.0.0.1:1/a" }, a2 = { url: "http://127.0.0.1:2/a" }, b = { command: "b" };
  assert.deepEqual(mergeResumeCallerServers({ a }, { a: a2 }, []), { servers: { a: a2 }, dropped: [] }, "saved and given: new definition");
  assert.deepEqual(mergeResumeCallerServers({ a }, { a, b }, []), { servers: { a }, dropped: ["b"] }, "given only: not added, listed");
  assert.deepEqual(mergeResumeCallerServers({}, { b }, []), { servers: {}, dropped: ["b"] }, "launched without servers");
  assert.deepEqual(mergeResumeCallerServers({ a, b }, { a }, []), { servers: { a, b }, dropped: [] }, "saved only: kept");
  assert.deepEqual(mergeResumeCallerServers({ a }, { a, d: b }, ["d"]), { servers: { a }, dropped: ["d"] }, "dropped at launch stays dropped");
  const forwarded = { url: "http://127.0.0.1:1/", headers: { X: "${AITERM_MCP_HEADER_0}" } };
  assert.throws(() => mergeResumeCallerServers({ forwarded }, { a }, []), /AGENT_RESUME_CONFLICT: Saved MCP server 'forwarded'/);
  assert.deepEqual(mergeResumeCallerServers({ forwarded }, { forwarded }, []).servers, { forwarded });
  assert.deepEqual(mergeResumeCallerServers({ a }, { a: b }, [], new Set(["a"])), { servers: {}, dropped: ["a"] }, "stdio over the user's http server");
});

test("HTTP-only Codex overrides are what 0.70.192 wrote", () => {
  assert.deepEqual(codex.codexMcpOverrides({ mcpServers: { h: { url: "http://127.0.0.1/", headers: { Authorization: "Bearer ${T}", "X-E": "${E}", "X-L": "v" } } } }),
    ['mcp_servers.h={url="http://127.0.0.1/",bearer_token_env_var="T",env_http_headers={"X-E"="E"},http_headers={"X-L"="v"}}']);
});
