import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// claude-machine-stream.md "Answer size" and remote-terminal.md "Receiver states".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oversized-answer-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { STREAM_ANSWER_LIMIT: limit, readClaudeStream, readStreamLines } = await import("../dist/claude-machine-stream.js");
const { readCodexStream } = await import("../dist/codex-machine-stream.js");
const { readAcpStream } = await import("../dist/acp-machine-stream.js");
const { agentClaudeMachineFilePath } = await import("../dist/harnesses/claude-machine.js");
const { agentCodexMachineFilePath } = await import("../dist/harnesses/codex-machine.js");
const { agentAcpMachineFilePath } = await import("../dist/acp-machine-stream.js");

const MB = 1024 * 1024;
const huge = "x\"\n".repeat(6 * MB); // 18 MB, with characters that grow when encoded
const editResult = JSON.stringify({ type: "user", uuid: "u1", message: { content: "ok" }, tool_use_result: { filePath: "/f", originalFile: huge } });
const encoded = lines => Buffer.byteLength(JSON.stringify(lines));
let counter = 0;
const place = (pathOf, text) => {
  const seat = { aiterm_session: `big${++counter}`, launch_id: "a".repeat(32) };
  const file = pathOf(seat.aiterm_session, seat.launch_id, "stream");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return { seat, file };
};
const oneFile = (...lines) => {
  const file = path.join(tmp, `lines${++counter}`);
  fs.writeFileSync(file, lines.map(line => line + "\n").join(""));
  return (start = 0, max = 200, bound = limit) => readStreamLines(file, start, fs.statSync(file).size, max, bound);
};

for (const [name, read, pathOf] of [["claude", readClaudeStream, agentClaudeMachineFilePath], ["codex", readCodexStream, agentCodexMachineFilePath], ["acp", readAcpStream, agentAcpMachineFilePath]]) {
  test(`${name}: a 17 MB line is shortened, the lines around it stay, and the cursor passes all of them`, async () => {
    const { seat, file } = place(pathOf, `{"a":1}\n${editResult}\n{"b":2}\n`);
    const got = [];
    let cursor, at_end = false;
    while (!at_end) {
      const read1 = await read(seat, { cursor, limit_bytes: limit });
      assert.ok(encoded(read1.lines) <= limit);
      assert.notEqual(read1.cursor, cursor);
      got.push(...read1.lines);
      ({ cursor, at_end } = read1);
    }
    assert.equal(cursor, `${seat.launch_id}:${fs.statSync(file).size}`);
    assert.deepEqual([got[0], got[2]], ['{"a":1}', '{"b":2}']);
    const short = JSON.parse(got[1]);
    assert.deepEqual([short.type, short.uuid, short.message.content, short.tool_use_result.filePath], ["user", "u1", "ok", "/f"]);
    assert.equal(short.tool_use_result.originalFile, `[aiterm: ${Buffer.byteLength(huge)} bytes omitted]`);
    // Readers inside the process pass no limit and get the original.
    assert.ok((await read(seat, { cursor: `${seat.launch_id}:8` })).lines[0] === editResult);
  });
}

test("many lines whose encoded sum passes the limit are split, unchanged", () => {
  const line = JSON.stringify({ t: "\"".repeat(MB) });
  const read = oneFile(line, line, line, line);
  const first = read();
  assert.ok(first.lines.length >= 1 && first.lines.length < 4 && first.more);
  assert.ok(encoded(first.lines) <= limit);
  const rest = read(first.offset);
  assert.deepEqual([...first.lines, ...rest.lines], [line, line, line, line]);
  assert.equal(rest.more, false);
});

test("a line under the limit is unchanged", () => {
  const line = JSON.stringify({ t: "y".repeat(9 * MB) });
  assert.deepEqual(oneFile(line)().lines, [line]);
});

test("a long line that is not JSON, or a control_request, is omitted and never shortened", () => {
  const request = JSON.stringify({ type: "control_request", request_id: "r", request: { input: { content: huge } } });
  for (const line of ["z".repeat(11 * MB), request]) {
    const read = oneFile('{"a":1}', line, '{"b":2}');
    const first = read();
    assert.deepEqual(first.lines, ['{"a":1}']);
    const second = read(first.offset);
    assert.deepEqual(JSON.parse(second.lines[0]), { aiterm: "line_omitted", bytes: Buffer.byteLength(line), stream_offset: first.offset });
    assert.equal(second.lines[1], '{"b":2}');
  }
});

test("only as many strings as needed are replaced, longest first", () => {
  const text = "t".repeat(70 * 1024);
  const [short] = oneFile(JSON.stringify({ content: [{ data: "A".repeat(11 * MB) }, { text }] }))().lines;
  const { content } = JSON.parse(short);
  assert.match(content[0].data, /^\[aiterm: \d+ bytes omitted\]$/);
  assert.equal(content[1].text, text);
});

// A fake terminal: the fake ssh answers MCP by hand, so the answer's size and field order are exact.
const fake = path.join(tmp, "server.mjs"), bin = path.join(tmp, "bin");
fs.writeFileSync(fake, `import readline from "node:readline";
const out = text => process.stdout.write(text + "\\n");
const big = "x".repeat(11 * 1024 * 1024);
const ok = (id, text) => out(JSON.stringify({ result: { content: [{ type: "text", text }] }, jsonrpc: "2.0", id }));
let held;
readline.createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.method === "initialize") out(JSON.stringify({ result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "aiterm-mcp", version: "0.70.194" } }, jsonrpc: "2.0", id: m.id }));
  if (m.method !== "tools/call") return;
  const name = m.params.name;
  if (name === "parallel") held = m.id;
  else if (name === "big_error") out(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: big } }));
  else if (name === "big_request") { out(JSON.stringify({ method: "sampling/createMessage", params: { big }, jsonrpc: "2.0", id: m.id })); ok(m.id, "after"); }
  else if (name === "big_orphan") out(big);
  else if (name === "big") {
    // The oversized answer, the parallel call's answer in the same write.
    out(JSON.stringify({ result: { content: [{ type: "text", text: big }] }, jsonrpc: "2.0", id: m.id }) + "\\n" + JSON.stringify({ result: { content: [{ type: "text", text: "parallel" }] }, jsonrpc: "2.0", id: held }));
  } else ok(m.id, String(process.pid));
});
`);
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh
case "$*" in *"-O exit"*) exit 0;; *aiterm-probe*) echo posix; exit 0;; esac
exec '${process.execPath}' '${fake}'
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
const { callRemoteTool } = await import("../dist/remote.js");

test("an oversized answer from a terminal fails only its own call; the session goes on", { skip: process.platform === "win32" }, async () => {
  const target = { host: "10.7.0.1", user: "kite", ssh: { known_hosts_file: "/k/known_hosts", identity_agent: "/run/agent.sock" } };
  const call = async name => (await callRemoteTool(target, name, {}, 20_000)).content[0].text;
  const session = await call("ok");
  const parallel = call("parallel");
  await new Promise(resolve => setTimeout(resolve, 200));
  await assert.rejects(call("big"), /REMOTE_ANSWER_TOO_LARGE: /);
  assert.equal(await parallel, "parallel");
  await assert.rejects(call("big_error"), /REMOTE_ANSWER_TOO_LARGE: /);
  assert.equal(await call("big_request"), "after");
  assert.equal(await call("ok"), session);
  await assert.rejects(call("big_orphan"), /CONNECTION_LOST/);
});
