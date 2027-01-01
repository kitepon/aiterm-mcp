import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { closeSession, observeAgentDone } from '../dist/core.js';
import { antigravityCatalog, antigravityAuthPane, antigravityAuthChoiceKey, antigravityStartupAction, antigravityPaneObservation, mergeAntigravityHooks, createAntigravityAgentMetadata, antigravityTranscriptText, antigravityQuotaLimit, resolveAntigravityModel } from '../dist/harnesses/antigravity.js';

test('Antigravity trusts only the exact displayed workspace across native separators and wrapping', () => {
  const screen = 'C:\\Users\\kite\\long-\nfolder\\fixture\n\nDo you trust the contents of this project?\n> Yes, I trust this folder\n  No, exit';
  assert.equal(antigravityStartupAction(screen, true, 'C:/Users/kite/long-folder/fixture')?.kind, 'antigravity_trust');
  assert.equal(antigravityStartupAction(screen, true, 'C:/Users/kite/long-folder'), null);
  assert.equal(antigravityStartupAction(screen, false, 'C:/Users/kite/long-folder/fixture'), null);
});

test('Antigravity distinguishes native generation, tool work, idle and blocked input', () => {
  assert.equal(antigravityPaneObservation('⣯ Working...\n>\nesc to cancel').state, 'busy');
  assert.equal(antigravityPaneObservation('⣯ Generating...\n>\nesc to cancel').state, 'busy');
  assert.equal(antigravityPaneObservation('>\n? for shortcuts').state, 'idle');
  // agy 1.5.7 draws a mode hint in the empty composer; one typed key replaces it.
  const rule = '─'.repeat(40), footer = '? for shortcuts                         auto · Gemini 4 Argon · medium';
  for (const hint of ['Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', 'Accept-edits mode: file edits auto-approved (shift+tab to cycle)',
    'Plan mode: research & plan only (shift+tab to cycle)', 'Best-of-N mode: fork into parallel arms and pick a winner (shift+tab to cycle)']) {
    const screen = `Antigravity CLI 1.5.7\n${rule}\n> ${hint}\n${rule}\n${footer}`;
    assert.deepEqual(antigravityPaneObservation(screen), { state: 'idle', reason: 'composer_ready' }, hint);
    assert.equal(antigravityAuthPane(screen).onboarding_complete, true, hint);
  }
  const wrapped = `${rule}\n> Best-of-N mode: fork into parallel arms and pick a winner (shift+tab\nto cycle)\n${rule}\n${footer}`;
  assert.equal(antigravityPaneObservation(wrapped).state, 'idle', 'the hint wrapped at the pane edge');
  for (const draft of ['> x', '> Auto mode: please explain this', '> fix the (shift+tab to cycle) text later please'])
    assert.equal(antigravityPaneObservation(`${rule}\n${draft}\n${rule}\n${footer}`).state, 'unknown', draft);
  assert.equal(antigravityPaneObservation('Do you trust the contents of this project?').state, 'blocked');
});

test('Antigravity catalog preserves real effort-specific IDs', () => {
  const catalog = antigravityCatalog('gemini-4-argon-medium\tGemini 4 Argon (Medium)\r\ngemini-4-argon-high\tGemini 4 Argon (High)\r\n');
  assert.equal(catalog.default_model, null);
  assert.deepEqual(catalog.models.map(row => [row.id, row.efforts]), [['gemini-4-argon-medium', ['medium']], ['gemini-4-argon-high', ['high']]]);
  assert.throws(() => antigravityCatalog('Please sign in'), /MODEL_CATALOG_INVALID/);
  assert.throws(() => antigravityCatalog('x\tX\nx\tX'), /Duplicate model ID/);
});

test('Antigravity TUI resolves a family and effort to one agy models row', async () => {
  const rows = antigravityCatalog(['pro-low', 'pro-high', 'orchestrator'].map(id => id + '\t' + id).join('\n'));
  let reads = 0;
  const families = () => { reads++; return { default_model: 'pro', models: [{ id: 'pro', default_effort: 'high' }] }; };
  const resolve = (model, effort, current = null) => resolveAntigravityModel(rows, model, effort, current, families);
  assert.equal(await resolve('pro', 'low'), 'pro-low');
  assert.equal(await resolve('pro-low', null), 'pro-low');
  assert.equal(await resolve('pro-low', 'low'), 'pro-low');
  assert.equal(await resolve('pro-low', 'high'), 'pro-high');
  assert.equal(await resolve('orchestrator', null), 'orchestrator');
  assert.equal(await resolve('pro', null, 'pro-low'), 'pro-low');
  assert.equal(await resolve(null, 'high', 'pro-low'), 'pro-high');
  assert.equal(await resolve(null, null, 'pro-low'), 'pro-low');
  assert.equal(reads, 0);
  assert.equal(await resolve('pro', null), 'pro-high');
  assert.equal(await resolve('pro', null, 'orchestrator'), 'pro-high');
  assert.equal(await resolve(null, 'low'), 'pro-low');
  for (const [model, effort, current] of [['pro', 'max'], ['orchestrator', 'high'], ['unknown', null], [null, 'high', 'orchestrator']])
    await assert.rejects(() => resolve(model, effort, current), /not in the catalog/);
});

test('Antigravity authentication has explicit menus, wrapped OAuth URL and code input', () => {
  const login = antigravityAuthPane('Select login method:\n > 1. Google OAuth\n   2. Use a Google Cloud project');
  assert.equal(login.ui.input, 'choice');
  assert.equal(login.native_input.selected_id, 'option-1');
  const paste = antigravityAuthPane('https://accounts.google.com/o/oauth2/auth?client_id=example&\n code_challenge=challenge&state=state\n──────────\nAfter authenticating, copy the code displayed in the browser and paste it below:\n authorization code...');
  assert.equal(paste.ui.stage, 'paste_code');
  assert.equal(paste.native_input.empty, true);
  assert.equal(new URL(paste.url).searchParams.get('state'), 'state');
  assert.equal(antigravityAuthPane('authorization code: ALREADY_TYPED').ui, undefined);
  const terms = 'Terms of Service & Data Use\n    [ ] Yes, I agree to help improve\n > Previous   [Done]';
  assert.equal(antigravityAuthChoiceKey(terms, 'option-3'), 'Right');
  assert.equal(antigravityAuthPane('Do you trust the contents of this project?').onboarding_complete, true);
});

test('Antigravity OAuth URL ends at the native blank line before the pager footer', () => {
  const screen = [
    ' Your browser should open automatically. If not:', '',
    ' https://accounts.google.com/o/oauth2/auth?client_id=fixture&state=fixture-',
    ' QA', '', '  (1–20 of 24 lines)', '', '  shift+up/down Navigate',
  ].join('\n');
  assert.equal(antigravityAuthPane(screen).url,
    'https://accounts.google.com/o/oauth2/auth?client_id=fixture&state=fixture-QA');
});

test('Antigravity reports invalid_grant without exposing the native rejection text', () => {
  const pane = antigravityAuthPane('OAuth error: invalid_grant\nARTIFICIAL_PRIVATE_DETAIL');
  assert.equal(pane.failed, true);
  assert.equal(pane.input_required, false);
  assert.equal(pane.ui, undefined);
  assert.equal(pane.url, null);
  assert.match(pane.message, /invalid_grant/);
  assert.ok(!JSON.stringify(pane).includes('ARTIFICIAL_PRIVATE_DETAIL'));
  assert.equal(antigravityAuthPane('Signing in...').failed, undefined);
  assert.equal(antigravityAuthPane('invalid_grant_suffix').failed, undefined);
});

test('Antigravity hook registration preserves other hooks and is idempotent', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hooks-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'hooks.json');
  fs.writeFileSync(file, JSON.stringify({ 'other-product': { Stop: [{ command: 'other' }] } }));
  assert.equal(mergeAntigravityHooks(file, '/node', '/hook.js'), 'configured');
  const body = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(body)['other-product'], { Stop: [{ command: 'other' }] });
  assert.equal(mergeAntigravityHooks(file, '/node', '/hook.js'), 'unchanged');
  assert.equal(fs.readFileSync(file, 'utf8'), body);
  const disabled = JSON.stringify({ 'aiterm-native': { enabled: false } });
  fs.writeFileSync(file, disabled);
  assert.throws(() => mergeAntigravityHooks(file, '/node', '/hook.js'), /ANTIGRAVITY_HOOK_DISABLED/);
  assert.equal(fs.readFileSync(file, 'utf8'), disabled);
});

test('Public Antigravity relogin confirms once and proves sign-out before starting login', {
  skip: process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0,
}, async t => {
  for (const [harness, afterLogout] of [['antigravity-cli', 'exit 0'], ['antigravity-machine', '']]) {
    await t.test(harness, async () => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-auth-'));
      const bin = path.join(cwd, 'agy');
      const account = path.join(cwd, 'fake-account');
      const logoutLog = path.join(cwd, 'logout-log');
      fs.writeFileSync(account, 'old');
      const requireTrust = path.join(cwd, 'trust-required');
      const trustLog = path.join(cwd, 'trust-log');
      fs.writeFileSync(bin, `#!/bin/bash
if [ "$1" = models ]; then
  if [ -f fake-account ]; then printf 'fixture\\tFixture model\\n'; exit 0; fi
  printf 'Please sign in to view available models\\n' >&2
  exit 1
fi
if [ -f fake-account ]; then
  if [ -f trust-required ]; then
    printf '%s\\n\\nDo you trust the contents of this project?\\n> Yes, I trust this folder\\n  No, exit\\n' "$PWD"
    IFS= read -r selection || exit 1
    [ -z "$selection" ] || exit 2
    printf 'trusted\\n' >> trust-log
    rm trust-required
    printf '\\033[2J\\033[H'
  fi
  printf '>\\n? for shortcuts\\n'
  IFS= read -r command || exit 1
  [ "$command" = /logout ] || exit 2
  printf '%s\\n' "$command" >> logout-log
  rm fake-account
  ${afterLogout}
fi
printf '\\033[2J\\033[HSelect login method:\\n> 1. Google OAuth\\n  2. Use a Google Cloud project\\n'
IFS= read -r choice || exit 1
printf new > fake-account
exit 0
`, { mode: 0o755 });
      const client = new Client({ name: 'agy-relogin-test', version: '1' });
      const auth = args => client.callTool({ name: 'agent_auth', arguments: { harness, ...args } });
      const sessions = new Set();
      try {
        await client.connect(new StdioClientTransport({
          command: process.execPath, args: [path.resolve('dist/index.js')],
          env: { ...process.env, ANTIGRAVITY_BIN: bin }, stderr: 'pipe',
        }));
        const plain = (await auth({ action: 'start', cwd })).structuredContent;
        assert.deepEqual([plain.status, plain.session_id], ['authenticated', null]);
        const answer = (receipt, id = 'option-1', expected_prompt_digest = receipt.auth_ui.prompt_digest) => auth({
          action: 'respond', session_id: receipt.session_id, expected_binding: receipt.auth_ui.binding,
          expected_prompt_digest, response: { kind: 'choice', id },
        });
        fs.writeFileSync(requireTrust, '');
        const startTrust = async () => {
          const reply = await auth({ action: 'start', cwd, relogin: true });
          assert.ok(!reply.isError, JSON.stringify(reply));
          const receipt = reply.structuredContent;
          sessions.add(receipt.session_id);
          assert.equal(receipt.status, 'blocked');
          assert.equal(receipt.auth_ui.title, 'Antigravity working folder trust confirmation');
          assert.equal(receipt.auth_ui.input, 'choice');
          assert.deepEqual(receipt.auth_ui.choices.map(choice => choice.id), ['option-2']);
          assert.ok(receipt.auth_ui.binding);
          assert.ok(receipt.auth_ui.message.includes(JSON.stringify(cwd)));
          return receipt;
        };
        const trust = await startTrust();
        const trustPoll = (await auth({ action: 'status', session_id: trust.session_id })).structuredContent;
        assert.equal(trustPoll.auth_ui.prompt_digest, trust.auth_ui.prompt_digest);
        assert.equal((await answer(trust)).structuredContent.effect, 'not_issued');
        await auth({ action: 'cancel', session_id: trust.session_id });
        assert.equal((await auth({ action: 'status', cwd })).structuredContent.status, 'authenticated');
        assert.equal(fs.readFileSync(account, 'utf8'), 'old');
        assert.equal(fs.existsSync(trustLog), false);
        assert.equal(fs.existsSync(logoutLog), false);

        const trustForCancel = await startTrust();
        const trustedForCancel = await answer(trustForCancel, 'option-2');
        assert.ok(!trustedForCancel.isError, JSON.stringify(trustedForCancel));
        assert.equal(trustedForCancel.structuredContent.auth_ui.title, 'Antigravity re-authentication');
        await auth({ action: 'cancel', session_id: trustForCancel.session_id });
        assert.equal((await auth({ action: 'status', cwd })).structuredContent.status, 'authenticated');
        assert.equal(fs.readFileSync(account, 'utf8'), 'old');
        assert.equal(fs.readFileSync(trustLog, 'utf8'), 'trusted\n');
        assert.equal(fs.existsSync(logoutLog), false);

        fs.writeFileSync(requireTrust, '');
        const freshTrust = await startTrust();
        const trusted = await answer(freshTrust, 'option-2');
        assert.ok(!trusted.isError, JSON.stringify(trusted));
        const confirmed = trusted.structuredContent;
        assert.equal(confirmed.auth_ui.title, 'Antigravity re-authentication');
        assert.deepEqual(confirmed.auth_ui.binding, freshTrust.auth_ui.binding);
        assert.notEqual(confirmed.auth_ui.prompt_digest, freshTrust.auth_ui.prompt_digest);
        assert.equal((await answer(freshTrust, 'option-2')).structuredContent.effect, 'not_issued');
        assert.equal(fs.existsSync(logoutLog), false);
        const stale = await answer(confirmed, 'option-1', '0'.repeat(64));
        assert.equal(stale.structuredContent.effect, 'not_issued');
        assert.equal(fs.existsSync(logoutLog), false);
        const submitted = await answer(confirmed);
        assert.ok(!submitted.isError, JSON.stringify(submitted));
        let receipt = submitted.structuredContent;
        for (const deadline = Date.now() + 6000; receipt.auth_ui.title !== 'Antigravity login method' && Date.now() < deadline;) {
          assert.equal(receipt.status, 'waiting', JSON.stringify(receipt));
          await new Promise(resolve => setTimeout(resolve, 50));
          receipt = (await auth({ action: 'status', session_id: confirmed.session_id })).structuredContent;
        }
        assert.equal(receipt.auth_ui.title, 'Antigravity login method');
        assert.equal(receipt.session_id, confirmed.session_id);
        assert.equal(receipt.auth_ui.binding.launch_id, confirmed.auth_ui.binding.launch_id);
        assert.equal(fs.existsSync(account), false);
        assert.equal((await answer(confirmed)).structuredContent.effect, 'not_issued');
        assert.equal(fs.readFileSync(logoutLog, 'utf8'), '/logout\n');
        const completed = await answer(receipt);
        assert.ok(!completed.isError, JSON.stringify(completed));
        assert.equal(completed.structuredContent.status, 'authenticated');
        assert.equal(fs.readFileSync(account, 'utf8'), 'new');
      } finally {
        await client.close();
        for (const session of sessions) closeSession(session);
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test('Public Antigravity logout uses official `agy logout` without spawning a PTY, and confirms unauthenticated', {
  skip: process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0,
}, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-direct-logout-'));
  const bin = path.join(cwd, 'agy');
  const account = path.join(cwd, 'fake-account');
  const ptyMarker = path.join(cwd, 'pty-spawned');
  fs.writeFileSync(account, 'old');
  fs.writeFileSync(bin, `#!/bin/bash
if [ "$1" = models ]; then
  if [ -f ${JSON.stringify(account)} ]; then printf 'fixture\\tFixture model\\n'; exit 0; fi
  printf 'Please sign in to view available models\\n' >&2
  exit 1
fi
if [ "$1" = logout ]; then rm -f ${JSON.stringify(account)}; exit 0; fi
touch ${JSON.stringify(ptyMarker)}
exit 2
`, { mode: 0o755 });
  const client = new Client({ name: 'agy-direct-logout-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [path.resolve('dist/index.js')],
      env: { ...process.env, ANTIGRAVITY_BIN: bin }, stderr: 'pipe',
    }));
    const out = (await client.callTool({ name: 'agent_auth', arguments: { harness: 'antigravity-cli', action: 'logout', cwd } })).structuredContent;
    assert.equal(out.status, 'blocked');
    assert.equal(fs.existsSync(account), false);
    assert.equal(fs.existsSync(ptyMarker), false, 'no PTY/TUI was started');
  } finally {
    await client.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('Public Antigravity logout falls back to ephemeral /logout PTY when agy has no logout subcommand', {
  skip: process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0,
}, async t => {
  for (const [harness, afterLogout] of [['antigravity-cli', 'exit 0'], ['antigravity-machine', '']]) {
    await t.test(harness, async () => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-logout-'));
      const bin = path.join(cwd, 'agy');
      const account = path.join(cwd, 'fake-account');
      const logoutLog = path.join(cwd, 'logout-log');
      const settingsLog = path.join(cwd, 'settings-log');
      fs.writeFileSync(account, 'old');
      fs.writeFileSync(bin, `#!/bin/bash
if [ "$1" = models ]; then
  if [ -f ${JSON.stringify(account)} ]; then printf 'fixture\\tFixture model\\n'; exit 0; fi
  printf 'Please sign in to view available models\\n' >&2
  exit 1
fi
if [ "$1" = logout ]; then printf 'error: unknown command "logout"\\nUsage: agy [command]\\n' >&2; exit 1; fi
if [ "$1" = --settings ]; then printf '%s\\n' "$2" >> ${JSON.stringify(settingsLog)}; fi
if [ -f ${JSON.stringify(account)} ]; then
  # Clear first, as the real TUI redraws: a command echo that is an exact multiple of the pane width otherwise joins the composer line.
  printf '\\033[2J\\033[H>\\n? for shortcuts\\n'
  IFS= read -r command || exit 1
  [ "$command" = /logout ] || exit 2
  printf '%s\\n' "$command" >> ${JSON.stringify(logoutLog)}
  rm -f ${JSON.stringify(account)}
  ${afterLogout}
fi
printf '\\033[2J\\033[HSelect login method:\\n> 1. Google OAuth\\n  2. Use a Google Cloud project\\n'
sleep 30
`, { mode: 0o755 });
      const client = new Client({ name: 'agy-logout-test', version: '1' });
      const auth = args => client.callTool({ name: 'agent_auth', arguments: { harness, ...args } });
      try {
        await client.connect(new StdioClientTransport({
          command: process.execPath, args: [path.resolve('dist/index.js')],
          env: { ...process.env, ANTIGRAVITY_BIN: bin }, stderr: 'pipe',
        }));
        const before = (await auth({ action: 'status', cwd })).structuredContent;
        assert.equal(before.status, 'authenticated');
        const out = (await auth({ action: 'logout', cwd })).structuredContent;
        assert.equal(out.status, 'blocked');
        assert.equal(out.session_id, null);
        assert.equal(out.auth_ui.stage, 'waiting');
        assert.equal(fs.existsSync(account), false);
        assert.equal(fs.readFileSync(logoutLog, 'utf8'), '/logout\n');
        const passedSettings = JSON.parse(fs.readFileSync(settingsLog, 'utf8').trim());
        assert.ok(Array.isArray(passedSettings.trustedWorkspaces) && passedSettings.trustedWorkspaces.length >= 1);
        const again = (await auth({ action: 'logout', cwd })).structuredContent;
        assert.equal(again.status, 'blocked');
        assert.equal(again.session_id, null);
        assert.equal(fs.readFileSync(logoutLog, 'utf8'), '/logout\n', 'already-signed-out logout does not spawn /logout again');
      } finally {
        await client.close();
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test('Public Antigravity fresh login uses official agy acp --login and accepts pasted authorization code', {
  skip: process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0,
}, async () => {
  const acpPrompt = [
    'Open this link in a browser to log in with Google:',
    '',
    '  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test&code_challenge=abc&code_challenge_method=S256&response_type=code&state=s1',
    '',
    'Then paste the authorization code, or the full URL of the page you land on, and press Enter:',
  ].join('\n');
  const parsedEmpty = antigravityAuthPane(acpPrompt);
  assert.equal(parsedEmpty.ui?.stage, 'paste_code');
  assert.equal(parsedEmpty.native_input?.kind, 'authorization_code');
  assert.equal(parsedEmpty.native_input?.empty, true);
  assert.match(parsedEmpty.url ?? '', /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
  const parsedFilled = antigravityAuthPane(`${acpPrompt}\npasted-code-123`);
  assert.equal(parsedFilled.native_input?.empty, false);
  assert.equal(parsedFilled.ui, undefined);

  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acp-login-'));
  const bin = path.join(cwd, 'agy');
  const account = path.join(cwd, 'fake-account');
  const argvLog = path.join(cwd, 'argv-log');
  fs.writeFileSync(bin, `#!/bin/bash
printf '%s\\n' "$*" >> ${JSON.stringify(argvLog)}
if [ "$1" = models ]; then
  if [ -f ${JSON.stringify(account)} ]; then printf 'fixture\\tFixture model\\n'; exit 0; fi
  printf 'Please sign in to view available models\\n' >&2
  exit 1
fi
[ "$1" = acp ] && [ "$2" = --login ] || exit 2
printf 'Open this link in a browser to log in with Google:\\n\\n  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test&response_type=code&state=s1\\n\\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\\n'
IFS= read -r code || exit 1
[ "$code" = "auth-code-xyz" ] || exit 3
printf 'logged-in' > ${JSON.stringify(account)}
exit 0
`, { mode: 0o755 });
  const client = new Client({ name: 'agy-acp-login-test', version: '1' });
  const auth = args => client.callTool({ name: 'agent_auth', arguments: { harness: 'antigravity-cli', ...args } });
  const sessions = new Set();
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [path.resolve('dist/index.js')],
      env: { ...process.env, ANTIGRAVITY_BIN: bin }, stderr: 'pipe',
    }));
    const started = (await auth({ action: 'start', cwd })).structuredContent;
    sessions.add(started.session_id);
    assert.equal(started.status, 'blocked');
    assert.equal(started.auth_ui.stage, 'paste_code');
    assert.match(started.url ?? '', /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
    const done = (await auth({
      action: 'respond',
      session_id: started.session_id,
      expected_binding: started.auth_ui.binding,
      expected_prompt_digest: started.auth_ui.prompt_digest,
      response: { kind: 'authorization_code', value: 'auth-code-xyz' },
    })).structuredContent;
    assert.equal(done.status, 'authenticated');
    assert.equal(fs.readFileSync(account, 'utf8'), 'logged-in');
    const invocations = fs.readFileSync(argvLog, 'utf8').trim().split('\n');
    assert.ok(invocations.includes('acp --login'), `expected acp --login in ${JSON.stringify(invocations)}`);
  } finally {
    await client.close();
    for (const session of sessions) closeSession(session);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('Antigravity hooks bind one conversation and publish only a fully idle final response', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hook-turn-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const meta = createAntigravityAgentMetadata('agy-hook-fixture', cwd, 'none', undefined, {
    agentRole: 'subagent', parentSessionId: 'host-root', delegationDepth: 1, lineage: 'host-root>antigravity:agy-hook-fixture', delegationAllowed: true,
  });
  const id = 'b8ffcfbd-0a02-490b-b3f6-15b37817ef52';
  const transcript = path.join(meta.antigravity_home, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const user = { step_index: 0, type: 'USER_INPUT', content: 'question' };
  const answer = { step_index: 2, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'final answer' };
  fs.writeFileSync(transcript, [user, answer].map(JSON.stringify).join('\n') + '\n');
  const payload = { conversationId: id, workspacePaths: [cwd], transcriptPath: transcript };
  const hook = (event, input) => {
    const result = spawnSync(process.execPath, ['dist/antigravity-hook.js', event], {
      env: { ...process.env, AITERM_AGENT_KIND: 'antigravity', AITERM_SESSION_ID: meta.aiterm_session, AITERM_AGENT_LAUNCH_ID: meta.launch_id },
      input: JSON.stringify(input), encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.ok(hook('SessionStart', payload).injectSteps[0].systemMessage.systemMessage.includes(meta.launch_id));
  const stop = { ...payload, executionNum: 0, fullyIdle: false, terminationReason: 'NO_TOOL_CALL', error: '' };
  hook('Stop', stop);
  assert.equal(fs.readFileSync(meta.event_file, 'utf8'), '');
  hook('Stop', { ...stop, fullyIdle: true, conversationId: 'd0beb454-2e41-49e3-8d40-0db62866e0bb' });
  assert.equal(fs.readFileSync(meta.event_file, 'utf8'), '');
  hook('Stop', { ...stop, fullyIdle: true });
  hook('Stop', { ...stop, fullyIdle: true });
  const events = fs.readFileSync(meta.event_file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.length, 1);
  assert.equal(events[0].done_status, 'turn_done');
  assert.equal(antigravityTranscriptText(meta, events[0]), 'final answer');
  fs.appendFileSync(transcript, JSON.stringify({ ...user, step_index: 3 }) + '\n');
  hook('Stop', { ...stop, fullyIdle: true });
  assert.equal(fs.readFileSync(meta.event_file, 'utf8').trim().split('\n').length, 1, 'A previous turn answer cannot satisfy the next turn');
  fs.appendFileSync(transcript, JSON.stringify({ ...answer, step_index: 4, content: 'second answer' }) + '\n');
  hook('Stop', { ...stop, fullyIdle: true });
  const second = fs.readFileSync(meta.event_file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(second.length, 2, 'executionNum zero is a new execution after a new native user step');
  assert.equal(second[1].turn_id, '3-0');
  assert.equal(antigravityTranscriptText(meta, second[1]), 'second answer');
});

test('Antigravity: a quota-stopped turn is rate_limited with the limit line; another ERROR stays an error with its text', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hook-quota-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const meta = createAntigravityAgentMetadata('agy-quota-fixture', cwd, 'none', undefined, {
    agentRole: 'subagent', parentSessionId: 'host-root', delegationDepth: 1, lineage: 'host-root>antigravity:agy-quota-fixture', delegationAllowed: true,
  });
  const id = 'c1a2b3c4-0a02-490b-b3f6-15b37817ef52';
  const transcript = path.join(meta.antigravity_home, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'question' }) + '\n');
  const payload = { conversationId: id, workspacePaths: [cwd], transcriptPath: transcript };
  const hook = (event, input) => spawnSync(process.execPath, ['dist/antigravity-hook.js', event], {
    env: { ...process.env, AITERM_AGENT_KIND: 'antigravity', AITERM_SESSION_ID: meta.aiterm_session, AITERM_AGENT_LAUNCH_ID: meta.launch_id },
    input: JSON.stringify(input), encoding: 'utf8', timeout: 5000 });
  hook('SessionStart', payload);
  // agy 1.5.5 Stop payload of a quota-stopped turn (captured 2026-11-11).
  const quota = 'generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 73h4m30s.';
  hook('Stop', { ...payload, executionNum: 0, fullyIdle: true, terminationReason: 'ERROR', error: quota });
  const [event] = fs.readFileSync(meta.event_file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual([event.done_status, event.reason, event.error], ['turn_error', 'ERROR', quota]);
  const limited = await observeAgentDone(meta.aiterm_session, { timeout: 0, cursor: 0 });
  assert.equal(limited.outcome, 'rate_limited');
  assert.equal(limited.rate_limit, 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 73h4m30s.');
  assert.equal(limited.failure.category, 'rate_limited');
  const offset = fs.statSync(meta.event_file).size;
  fs.appendFileSync(transcript, JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'again' }) + '\n');
  hook('Stop', { ...payload, executionNum: 0, fullyIdle: true, terminationReason: 'ERROR', error: 'tool crashed' });
  const failed = await observeAgentDone(meta.aiterm_session, { timeout: 0, cursor: offset });
  assert.deepEqual([failed.outcome, failed.error, failed.rate_limit], ['error', 'Antigravity execution ended: ERROR: tool crashed', null]);
  assert.equal(antigravityQuotaLimit(undefined), null);
});

test("public Antigravity model catalogs list ACP families with their own thought levels and never send a prompt", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-models-"));
  const script = path.join(dir, "fake-agy.cjs");
  const bin = path.join(dir, process.platform === "win32" ? "agy.cmd" : "agy");
  const log = path.join(dir, "calls.jsonl");
  const rejectAuth = path.join(dir, "reject-auth");
  const hashbang = process.platform === "win32" ? "" : "#!/usr/bin/env node\n";
  fs.writeFileSync(script, hashbang + `
const fs = require("node:fs");
const readline = require("node:readline");
const record = value => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + "\\n");
const args = process.argv.slice(2);
record(args);
if (args.join(" ") === "--version") {
  console.log("1.5.20");
} else if (args.join(" ") === "acp") {
  // Real agy carries the previous thought_level over when the new family also offers it.
  const families = { "gemini-pro": ["low", "high"], "gemini-lite": ["low"], "gemini-flash": ["low", "high"], orchestrator: [], refused: [] };
  let model = "gemini-pro", level = "high";
  const configOptions = () => [
    { id: "model", currentValue: model, options: Object.keys(families).map(value => ({ value, name: value.toUpperCase() })) },
    ...(families[model].length ? [{ id: "thought_level", currentValue: level, options: families[model].map(value => ({ value })) }] : []),
  ];
  readline.createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line);
    record(method);
    const reply = { jsonrpc: "2.0", id };
    if (method === "initialize") reply.result = { protocolVersion: 1 };
    else if (method === "session/new") {
      if (fs.existsSync(${JSON.stringify(rejectAuth)})) reply.error = { code: -32000 };
      else reply.result = { sessionId: "fixture", configOptions: configOptions() };
    } else if (method === "session/set_config_option") {
      if (params.value === "refused") reply.error = { code: -32602 };
      else {
        if (params.configId === "model") {
          model = params.value;
          if (families[model].length && !families[model].includes(level)) level = families[model][0];
        } else level = params.value;
        reply.result = { configOptions: configOptions() };
      }
    } else process.exit(2);
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {} }));
    console.log(JSON.stringify(reply));
  });
} else process.exitCode = 3;
`, { mode: 0o755 });
  if (process.platform === "win32") fs.writeFileSync(bin, `@echo off\r\nset "dp0=%~dp0"\r\n"${process.execPath}" "%dp0%fake-agy.cjs" %*\r\n`);
  else fs.renameSync(script, bin);
  const client = new Client({ name: "agy-models-test", version: "1" });
  const models = harness => client.callTool({ name: "agent_models", arguments: { harness, cwd: dir } });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [path.resolve("dist/index.js")],
      env: { ...process.env, ANTIGRAVITY_BIN: bin }, stderr: "pipe",
    }));
    for (const harness of ["antigravity-cli", "antigravity-machine"]) {
      const response = await models(harness);
      assert.ok(!response.isError, JSON.stringify(response));
      const result = response.structuredContent;
      assert.equal(result.schema, "aiterm.agent-models.v1");
      assert.equal(result.harness, harness);
      assert.equal(result.source, "agy acp");
      assert.equal(result.harness_version, "1.5.20");
      assert.equal(result.default_model, "gemini-pro");
      assert.deepEqual(result.models.map(row => [row.id, row.efforts, row.default_effort]), [
        ["gemini-pro", ["low", "high"], "high"], ["gemini-lite", ["low"], "low"],
        ["gemini-flash", ["low", "high"], "high"], ["orchestrator", [], null],
      ]);
    }
    const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    assert.deepEqual(calls.filter(Array.isArray), [["acp"], ["--version"], ["acp"], ["--version"]]);
    assert.ok(!calls.includes("session/prompt"));
    fs.writeFileSync(rejectAuth, "");
    const refused = await models("antigravity-cli");
    assert.ok(refused.isError);
    assert.match(refused.content[0].text, /MODEL_CATALOG_UNAVAILABLE/);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
