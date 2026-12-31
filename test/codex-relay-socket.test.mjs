import './seat-env.mjs'; // 最初のimportに置く（ADR 0121）
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { withCodexRelay } from '../dist/codex-relay-client.js';
import { parentRelaySocket } from '../dist/codex-relay-config.js';
import { nativeCodexGoalSocket } from '../dist/codex-goal-connection.js';

const skip = process.platform === 'win32';
const code = expected => error => error.delivery_code === expected;
const connect = path => withCodexRelay(path, request => request('ping', {}), 2_000);

function folder(t, mode = 0o700) {
  const root = mkdtempSync('/tmp/aiterm-sock-'); // short: a Unix socket path has about 100 bytes
  chmodSync(root, mode);
  t.after(() => { chmodSync(root, 0o700); rmSync(root, { recursive: true, force: true }); });
  return root;
}

async function server(t, path) {
  const http = createServer(), ws = new WebSocketServer({ server: http });
  ws.on('connection', client => client.on('message', data => {
    const call = JSON.parse(data.toString());
    if (call.id) client.send(JSON.stringify({ id: call.id, result: call.method === 'ping' ? 'pong' : {} }));
  }));
  http.listen(path); await once(http, 'listening'); chmodSync(path, 0o600);
  t.after(async () => { for (const client of ws.clients) client.terminate(); await new Promise(resolve => http.close(resolve)); });
  return path;
}

// Codex: the advertised path is a link to the socket in another folder of the same user.
async function advertised(t) {
  const target = await server(t, join(folder(t), 'daemon.sock'));
  const root = folder(t), link = join(root, '100.sock');
  symlinkSync(target, link);
  return { root, link, target };
}

test('a link to the own socket connects, also as the relay socket of a parent and as the native goal socket', { skip }, async t => {
  const { root, link, target } = await advertised(t);
  assert.equal(await connect(link), 'pong');
  assert.equal(parentRelaySocket({ socket_root: root }, [{ pid: 1000, parent_pid: 100 }], 1000), realpathSync(target));
  const home = folder(t);
  mkdirSync(join(home, 'app-server-control'), { mode: 0o755 });
  symlinkSync(target, join(home, 'app-server-control', 'app-server-control.sock'));
  assert.equal(nativeCodexGoalSocket(home), realpathSync(target));
});

test('a plain own socket connects from a folder that only the owner can write', { skip }, async t => {
  for (const mode of [0o700, 0o755]) assert.equal(await connect(await server(t, join(folder(t, mode), 's.sock'))), 'pong');
});

test('a folder or target that another user could use is refused', { skip }, async t => {
  const writable = await server(t, join(folder(t), 's.sock'));
  chmodSync(join(writable, '..'), 0o770);
  await assert.rejects(connect(writable), code('CODEX_RELAY_PATH_INVALID'));
  const open = await advertised(t);
  chmodSync(open.target, 0o666);
  await assert.rejects(connect(open.link), code('CODEX_RELAY_PATH_INVALID'));
  const root = folder(t);
  writeFileSync(join(root, 'file'), '', { mode: 0o600 });
  symlinkSync(join(root, 'file'), join(root, 'to-file.sock'));
  symlinkSync(join(root, 'loop.sock'), join(root, 'loop.sock'));
  for (const name of ['to-file.sock', 'loop.sock']) await assert.rejects(connect(join(root, name)), code('CODEX_RELAY_PATH_INVALID'));
});

test('a dangling link counts as a missing socket, and the parent search goes on', { skip }, async t => {
  const { root, target } = await advertised(t);
  symlinkSync(join(root, 'gone'), join(root, '200.sock'));
  await assert.rejects(connect(join(root, '200.sock')), code('CODEX_RELAY_UNAVAILABLE'));
  const rows = [{ pid: 1000, parent_pid: 200 }, { pid: 200, parent_pid: 100 }];
  assert.equal(parentRelaySocket({ socket_root: root }, rows, 1000), realpathSync(target));
  assert.throws(() => parentRelaySocket({ socket_root: root }, [rows[0]], 1000), code('CODEX_STEER_RESTART_REQUIRED'));
});
