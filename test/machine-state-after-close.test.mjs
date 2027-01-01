import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentsDir } from '../dist/agent-shared.js';
import { agentClaudeMachineFilePath } from '../dist/harnesses/claude-machine.js';
import { agentCodexMachineFilePath } from '../dist/harnesses/codex-machine.js';
import { agentAcpMachineFilePath } from '../dist/acp-machine-stream.js';
import { closeSession, openSession, retireSavedAgentSessions, send } from '../dist/core.js';

const dist = name => fileURLToPath(new URL('../dist/' + name, import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (done, label) => { for (let i = 0; i < 200; i++, await sleep(50)) if (done()) return; assert.fail(label); };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// The host outlives the close of its terminal and publishes "exited" once its CLI ends. That must not bring the removed file back.
for (const [harness, filePath, extra] of [
  ['claude', agentClaudeMachineFilePath, []],
  ['codex', agentCodexMachineFilePath, []],
  ['acp', agentAcpMachineFilePath, []],
]) {
  test('closing a ' + harness + ' machine seat leaves no machine-state file', { skip: process.platform === 'win32' }, async () => {
    const name = 'gone_' + harness, launch = 'a'.repeat(32);
    openSession(name);
    const [stream, input, state] = ['stream', 'input', 'state'].map(kind => filePath(name, launch, kind));
    fs.mkdirSync(agentsDir(), { recursive: true });
    fs.writeFileSync(input, '');
    const pidFile = path.join(agentsDir(), 'pids-' + harness);
    // A CLI that survives the hangup and ends a moment after its input closes, as the real ones do.
    const cli = 'process.on("SIGHUP",()=>{});require("fs").writeFileSync(' + JSON.stringify(pidFile) + ',"host "+process.ppid+" end");'
      + 'process.stdin.resume();process.stdin.on("end",()=>setTimeout(()=>process.exit(0),300))';
    const q = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
    send(name, [process.execPath, dist(harness + '-machine-host.js'), '--stream-file', stream, '--input-file', input, '--state-file', state, ...extra,
      '--', process.execPath, '-e', cli, '--'].map(q).join(' '), { force: true });
    const hostPid = () => fs.existsSync(pidFile) ? Number(/^host (\d+) end$/.exec(fs.readFileSync(pidFile, 'utf8'))?.[1]) : 0;
    await until(() => fs.existsSync(state) && hostPid(), 'host did not start');
    const host = hostPid();
    closeSession(name);
    await until(() => !alive(host), 'host did not exit');
    assert.deepEqual(fs.readdirSync(agentsDir()).filter(file => file.startsWith(name + '.')), []);
  });
}

test('the sweep removes files left without a record, and keeps those of a live or launching seat', async () => {
  const launch = 'b'.repeat(32);
  const put = (name, suffix) => { fs.mkdirSync(agentsDir(), { recursive: true }); fs.writeFileSync(path.join(agentsDir(), name + '.' + launch + suffix), '{}'); };
  put('left', '.claude-machine-state.json'); put('left', '.acp-machine-state.json.tmp'); put('left', '.fork-source.json');
  put('live', '.codex-machine-state.json');
  put('launching', '.claude-machine-state.json'); put('launching', '.agent.json');
  await retireSavedAgentSessions(new Set(['live']));
  const of = name => fs.readdirSync(agentsDir()).filter(file => file.startsWith(name + '.')).map(file => file.slice(name.length + 34)).sort();
  assert.deepEqual(of('left'), ['fork-source.json']);
  assert.deepEqual(of('live'), ['codex-machine-state.json']);
  assert.deepEqual(of('launching'), ['agent.json', 'claude-machine-state.json']);
});
