import './seat-env.mjs'; // 最初のimportに置く（ADR 0121）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const hasTmux = spawnSync(process.platform === 'win32' ? 'psmux' : 'tmux', ['-V']).status === 0;

test('試験入口は席のstate・系譜・tmuxを外し、個別試験の保存場所を優先する', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-fixture-'));
  const inherited = join(root, 'owner-state');
  const individual = join(root, 'individual');
  mkdirSync(inherited);
  mkdirSync(individual);
  const registration = join(inherited, 'registration.json');
  writeFileSync(registration, 'keep owner registration\n');
  const stateModule = new URL('../dist/state-root.js', import.meta.url).href;
  try {
    const result = spawnSync(process.execPath, ['--import', new URL('./seat-env.mjs', import.meta.url).href,
      '--input-type=module', '-e', `
        import { existsSync } from 'node:fs';
        const { runtimeStateBase } = await import(${JSON.stringify(stateModule)});
        const initial = runtimeStateBase();
        const environment = Object.fromEntries(['AITERM_STATE_BASE', 'AITERM_AGENT_ROLE', 'AITERM_AGENT_SESSION_ID',
          'AITERM_AGENT_DEPTH', 'AITERM_AGENT_LINEAGE', 'AITERM_AGENT_DELEGATION_ALLOWED', 'AITERM_SESSION_ID',
          'TMUX', 'TMUX_PANE'].map(key => [key, process.env[key] ?? null]));
        const temporary = ['TEMP', 'TMP', 'XDG_RUNTIME_DIR'].map(key => process.env[key]);
        const socketTmpdir = process.env.TMPDIR ?? null;
        process.env.TMPDIR = process.env.AITERM_TEST_INDIVIDUAL_STATE;
        process.env.XDG_RUNTIME_DIR = process.env.AITERM_TEST_INDIVIDUAL_STATE;
        console.log(JSON.stringify({ initial, exists: existsSync(initial), environment, temporary, socketTmpdir,
          individual: runtimeStateBase() }));
      `], { encoding: 'utf8', timeout: 10000, env: {
      ...process.env, AITERM_STATE_BASE: inherited, AITERM_AGENT_ROLE: 'subagent',
      AITERM_AGENT_SESSION_ID: 'owner', AITERM_AGENT_DEPTH: '1', AITERM_AGENT_LINEAGE: 'host-root>claude:owner',
      AITERM_AGENT_DELEGATION_ALLOWED: 'true', AITERM_SESSION_ID: 'owner',
      TMUX: '/owner/socket,1,0', TMUX_PANE: '%0', AITERM_TEST_INDIVIDUAL_STATE: individual,
    } });
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.exists, true);
    assert.equal(existsSync(data.initial), process.platform === 'win32', 'Windowsの子rootは並行走者の終了まで保持し、POSIXは子の終了時に消す');
    assert.notEqual(data.initial, inherited);
    assert.deepEqual(Object.values(data.environment), Array(9).fill(null));
    assert.deepEqual(data.temporary, Array(3).fill(data.initial));
    assert.equal(data.socketTmpdir, process.platform === 'win32' ? null : data.initial);
    assert.equal(data.individual, individual);
    assert.equal(readFileSync(registration, 'utf8'), 'keep owner registration\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the real test runner keeps separate Windows worker roots until all workers finish', () => {
  const tree=fileURLToPath(new URL('..',import.meta.url));
  const root=mkdtempSync(join(tmpdir(),'seat-runner-'));
  const { AITERM_TEST_RUN_ROOT: _runRoot, NODE_TEST_CONTEXT: _context, ...env } = process.env;
  try {
    for(const file of ['test/seat-env.mjs','scripts/run-seat-tests.mjs']) {
      mkdirSync(dirname(join(root,file)),{recursive:true});
      writeFileSync(join(root,file),readFileSync(join(tree,file)));
    }
    writeFileSync(join(root,'package.json'),JSON.stringify({type:'module'}));
    const a=join(root,'a.json');
    writeFileSync(join(root,'test/a.test.mjs'), `import './seat-env.mjs';
      import test from 'node:test';import fs from 'node:fs';
      test('a',()=>{const r={root:process.env.TEMP,owner:process.env.AITERM_TEST_RUN_ROOT,pid:process.pid};fs.writeFileSync(${JSON.stringify(a)},JSON.stringify(r));console.log('ROOT_RECEIPT '+JSON.stringify(r));});`);
    writeFileSync(join(root,'test/b.test.mjs'), `import './seat-env.mjs';
      import test from 'node:test';import fs from 'node:fs';import assert from 'node:assert/strict';
      test('b',async()=>{// a's whole start and exit fit in here; a busy Windows runner took more than 5 s.
        const deadline=Date.now()+60000;let a,alive=true;
        while(alive&&Date.now()<deadline){if(fs.existsSync(${JSON.stringify(a)})){a=JSON.parse(fs.readFileSync(${JSON.stringify(a)},'utf8'));try{process.kill(a.pid,0);}catch(e){if(e.code!=='ESRCH')throw e;alive=false;}}
          if(alive)await new Promise(r=>setTimeout(r,10));}
        assert(a&&!alive,'first worker must have exited');
        if(process.platform==='win32'){assert(fs.existsSync(a.root),'an exited worker must retain its shared MSYS mount');assert.equal(a.owner,process.env.AITERM_TEST_RUN_ROOT);}
        console.log('ROOT_RECEIPT '+JSON.stringify({root:process.env.TEMP,owner:process.env.AITERM_TEST_RUN_ROOT}));});`);
    const run=args=>spawnSync(process.execPath,['scripts/run-seat-tests.mjs',...args],{cwd:root,env,encoding:'utf8',timeout:90000});
    const bad=run(['--test','']);assert.notEqual(bad.status,0);assert.match(bad.stderr,/test files must be explicit/);
    if(process.platform==='win32') {
      const invalid=spawnSync(process.execPath,['scripts/run-seat-tests.mjs','--test','test/a.test.mjs'],{cwd:root,env:{...env,AITERM_TEST_RUN_ROOT:''},encoding:'utf8'});
      assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/Windows test run root must be an existing directory/);
      const direct=spawnSync(process.execPath,['--import','./test/seat-env.mjs','--test','test/a.test.mjs','test/b.test.mjs'],{cwd:root,env,encoding:'utf8',timeout:90000});
      assert.notEqual(direct.status,0,'worker-only preload is the old failing boundary');
      assert.match(direct.stdout+direct.stderr,/an exited worker must retain its shared MSYS mount/);
      rmSync(a,{force:true});
    }
    const result=run(['--test','test/a.test.mjs','test/b.test.mjs']);assert.equal(result.status,0,result.stdout+result.stderr);
    const rows=result.stdout.split(/\r?\n/).filter(s=>s.includes('ROOT_RECEIPT ')).map(s=>JSON.parse(s.slice(s.indexOf('ROOT_RECEIPT ')+13)));
    assert.equal(rows.length,2);assert.notEqual(rows[0].root,rows[1].root);
    for(const row of rows){if(process.platform==='win32')assert.equal(dirname(row.root),row.owner);assert.equal(existsSync(row.root),false,'the runner removes worker roots after completion');}
    if(process.platform==='win32')assert.equal(existsSync(rows[0].owner),false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

// 試験fileは、入口（--import）を通らずに流される事がある。引数が空の`node --test`は、その場所から下の試験fileを全部拾う（ADR 0087の追記）。
// 走者が既定で拾うのは、名前が試験の形のfile（*.test.mjs など）と、`test`という名前のフォルダの下のfile全部。
// `test/`の共通の準備（*-support.mjs）と`scripts/`の試験も拾われるので、同じに最初のimportで前処理を読む。
// 読まないfileは、ここに名前と訳を書いた物だけ。
const WITHOUT_PRELOAD = {
  'test/seat-env.mjs': '前処理そのもの',
  'test/fixtures/codex-hook-queue.mjs': '試験が引数と標準入力を渡して起こす補助。単独では何もしない',
  'test/fixtures/codex-parent-receiver.mjs': '試験が引数と標準入力を渡して起こす補助。単独では何もしない',
  'test/fixtures/execution-block-native.mjs': 'seat-env後だけ明示preloadする副作用専用fixture。native/process/networkを禁止し、製品作用を始めない',
  'test/fixtures/execution-process-worker.mjs': '引数とIPCのある合成workerのみ。引数が無ければ作用前に拒否し、渡された隔離scope以外を参照しない',
  'test/fixtures/windows-codex-msix.mjs': '試験が引数を渡して起こす補助。引数が無いと、何もする前に落ちる',
  'scripts/test.mjs': '`npm test`の入口。自分では試験を流さず、前処理を読む走者（run-seat-tests.mjs）を起こす。envはTESTGATE_*を含め丸ごと引き継ぐ',
  'scripts/experiments/codex-queue-hook.test.mjs': '実物のCodexの試し。AITERM_TEST_CODEX_BINARYを渡した時だけ動く',
  'scripts/experiments/codex-stdio-relay.test.mjs': '実物のCodexの試し。AITERM_TEST_CODEX_BINARYを渡した時だけ動く',
};
test('走者が拾うfileは、最初のimportで前処理を読む', () => {
  const tree = fileURLToPath(new URL('..', import.meta.url));
  const picked = [];
  const visit = (directory, underTest) => {
    for (const entry of readdirSync(join(tree, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') visit(file, underTest || entry.name === 'test');
      } else if (/\.[cm]?js$/.test(entry.name)) {
        const stem = entry.name.replace(/\.[cm]?js$/, '');
        if (underTest || /(?:\.test|-test|_test)$/.test(stem) || stem.startsWith('test-') || stem === 'test') picked.push(file);
      }
    }
  };
  visit('test', true);
  visit('scripts', false);
  const without = picked.filter((file) => {
    const first = readFileSync(join(tree, file), 'utf8').split('\n').find(line => line.startsWith('import '));
    return !(file.startsWith('test/') ? /^import ['"]\.\/seat-env\.mjs['"];/ : /^import ['"]\.\.\/test\/seat-env\.mjs['"];/).test(first ?? '');
  });
  assert.deepEqual(without.sort(), Object.keys(WITHOUT_PRELOAD).sort());
});

// 前処理を読まない実物のCodexの試しは、実行ファイルを渡されなければ、1本も動かない（端末に入っているCodexを探しに行かない）。
test('実物のCodexの試しは、実行ファイルを渡されなければ全部飛ぶ', () => {
  const tree = fileURLToPath(new URL('..', import.meta.url));
  const { NODE_TEST_CONTEXT: _context, AITERM_TEST_CODEX_BINARY: _binary, ...env } = process.env;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap',
    ...Object.keys(WITHOUT_PRELOAD).filter(file => file.startsWith('scripts/experiments/'))], { cwd: tree, encoding: 'utf8', timeout: 60000, env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^# pass 0$/m);
  assert.match(result.stdout, /^# fail 0$/m);
  assert.match(result.stdout, /^# skipped [1-9]\d*$/m);
});

test('入口を通らずに前処理を最初のimportで読んだprocessも、席のstateと系譜を引き継がない', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-direct-'));
  const inherited = join(root, 'owner-state');
  mkdirSync(inherited);
  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import ${JSON.stringify(new URL('./seat-env.mjs', import.meta.url).href)};
        import { runtimeStateBase } from ${JSON.stringify(new URL('../dist/state-root.js', import.meta.url).href)};
        console.log(JSON.stringify({ base: runtimeStateBase(), temp: process.env.TEMP,
          environment: ['AITERM_STATE_BASE', 'AITERM_SESSION_ID', 'AITERM_AGENT_SESSION_ID', 'AITERM_AGENT_LINEAGE', 'TMUX']
            .map(key => process.env[key] ?? null) }));
      `], { encoding: 'utf8', timeout: 10000, env: {
      ...process.env, AITERM_STATE_BASE: inherited, AITERM_SESSION_ID: 'owner', AITERM_AGENT_SESSION_ID: 'owner',
      AITERM_AGENT_LINEAGE: 'host-root>claude:owner', TMUX: '/owner/socket,1,0',
    } });
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.base, data.temp);
    assert.notEqual(data.base, inherited);
    assert.deepEqual(data.environment, Array(5).fill(null));
    assert.deepEqual(readdirSync(inherited), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 席の環境（置き場を指すAITERM_STATE_BASEと系譜）を継いだprocessが、入口を通らずに、席を登録して片付ける（2026-10-13にBellTeamの席で起きた形）。
// 親が指していた置き場の記録は、名前も中身も変わらない。置き場も席も偽物で、本物の席の記録は使わない。
test('席の置き場を指す環境から入口なしで席を登録して片付けても、その置き場の記録は変わらない', { skip: hasTmux ? false : 'tmux 未インストール' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-owner-'));
  const state = join(root, 'state');
  const agents = join(state, `aiterm-mcp-${typeof process.getuid === 'function' ? process.getuid() : 0}`, 'agents');
  mkdirSync(agents, { recursive: true });
  // 親の席の記録に見立てた物と、試験の席と同じ名前の記録（名前で選ぶ片付けが届いても分かるように）。
  for (const [name, body] of [
    ['bot-owner.0123456789abcdef0123456789abcdef.agent.json', '{"kind":"claude","aiterm_session":"bot-owner"}\n'],
    ['bot-owner.0123456789abcdef0123456789abcdef.events.jsonl', '{"type":"agent_done"}\n'],
    ['bot-owner.0123456789abcdef0123456789abcdef.claude-settings.json', '{}\n'],
    ['bot-owner.0123456789abcdef0123456789abcdef.interim.json', '{}\n'],
    ['seat_guard.fedcba9876543210fedcba9876543210.agent.json', '{"kind":"claude","aiterm_session":"seat_guard"}\n'],
  ]) writeFileSync(join(agents, name), body);
  const snapshot = () => readdirSync(agents).sort().map(name => [name, readFileSync(join(agents, name), 'utf8'), statSync(join(agents, name)).mtimeMs]);
  const before = snapshot();
  const moduleUrl = file => JSON.stringify(new URL(file, import.meta.url).href);
  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import ${moduleUrl('./seat-env.mjs')};
        import * as fs from 'node:fs';
        import * as path from 'node:path';
        import * as core from ${moduleUrl('../dist/core.js')};
        import { createClaudeAgentMetadata } from ${moduleUrl('../dist/harnesses/claude.js')};
        const meta = createClaudeAgentMetadata('seat_guard', null, 'none', null, null, { agentRole: 'subagent', parentSessionId: 'host-root',
          delegationDepth: 1, lineage: 'host-root>claude:seat_guard', delegationAllowed: true }, null, null);
        const own = path.dirname(meta.event_file);
        const registered = fs.readdirSync(own);
        core.closeSession('seat_guard');
        const closed = fs.readdirSync(own);
        core.killAll();
        console.log(JSON.stringify({ own, registered, closed }));
      `], { encoding: 'utf8', timeout: 30000, env: {
      ...process.env, AITERM_STATE_BASE: state, AITERM_SESSION_ID: 'bot-owner', AITERM_AGENT_SESSION_ID: 'bot-owner',
      AITERM_AGENT_ROLE: 'subagent', AITERM_AGENT_LINEAGE: 'host-root>claude:bot-owner', TMUX: '/owner/socket,1,0', TMUX_PANE: '%0',
    } });
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.ok(!data.own.startsWith(root), `試験の席の登録が、親の置き場へ書かれた: ${data.own}`);
    assert.ok(data.registered.some(name => /^seat_guard\.[0-9a-f]{32}\.agent\.json$/.test(name)), '試験の席は、自分の置き場に登録される');
    assert.deepEqual(data.closed.filter(name => name.startsWith('seat_guard.')), [], '片付けは、自分の置き場の登録を消す');
    assert.deepEqual(snapshot(), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// BellTeamのSEC-012の受け入れの確かめ。親が、本番に見立てた偽の置き場（ログイン・設定・席の記録を置いた物）を、homeと名指しの変数の両方で指し、
// 形の違う名前の鍵を持っている。前処理を通ったprocessでは、(1) 親の値が1つも残らない、(2) 製品が決めるharnessと状態の置き場が全部、試験の置き場の中、
// (3) gitが親の設定と認証の補助を見ない、(4) 親の置き場の中身が変わらない。本物のログインや席の記録は使わない。
// USERPROFILEだけは残る（Windowsの利用者フォルダは差し替えない）。残っても、製品が決める置き場はそこへ行かない事を見る。
for (const [label, preload] of [['入口（--import）', true], ['最初のimportだけ', false]]) {
  test(`親の本番相当の置き場と鍵を、試験のprocessへ渡さない: ${label}`, () => {
    const mark = 'owner-production';
    const root = mkdtempSync(join(tmpdir(), 'seat-prod-'));
    const owner = join(root, mark);
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const files = {
      '.codex/auth.json': '{"tokens":"owner"}\n',
      '.codex/config.toml': 'model = "owner"\n',
      '.grok/auth.json': '{"key":"owner"}\n',
      '.claude/.credentials.json': '{"claudeAiOauth":"owner"}\n',
      '.claude/settings.json': '{"hooks":{}}\n',
      '.cursor/cli-config.json': '{"auth":"owner"}\n',
      '.config/gh/hosts.yml': 'github.com:\n  oauth_token: owner\n',
      '.config/aiterm-mcp/runtime-error-reporting.json': '{"enabled":true}\n',
      '.gitconfig': '[credential]\n\thelper = owner-helper\n[user]\n\tname = owner-name\n',
      '.npmrc': '//registry.npmjs.org/:_authToken=owner\n',
      [`state/aiterm-mcp-${uid}/agents/bot-owner.0123456789abcdef0123456789abcdef.agent.json`]: '{"kind":"claude"}\n',
    };
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(join(owner, name)), { recursive: true });
      writeFileSync(join(owner, name), body);
    }
    const listed = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
      ? listed(join(directory, entry.name)) : [join(directory, entry.name)]);
    const snapshot = () => listed(owner).sort().map(file => [file, readFileSync(file, 'utf8'), statSync(file).mtimeMs]);
    const before = snapshot();
    const inherited = {
      // 置き場
      HOME: owner, USERPROFILE: owner, CODEX_HOME: join(owner, '.codex'), GROK_HOME: join(owner, '.grok'), GROK_AUTH_PATH: join(owner, '.grok', 'auth.json'),
      CLAUDE_CONFIG_DIR: join(owner, '.claude'), CURSOR_HOME: join(owner, '.cursor'), GH_CONFIG_DIR: join(owner, '.config', 'gh'),
      GIT_CONFIG_GLOBAL: join(owner, '.gitconfig'), XDG_CONFIG_HOME: join(owner, '.config'), XDG_STATE_HOME: join(owner, '.local', 'state'),
      XDG_DATA_HOME: join(owner, '.local', 'share'), XDG_CACHE_HOME: join(owner, '.cache'), npm_config_userconfig: join(owner, '.npmrc'),
      npm_config_cache: join(owner, '.npm'), AITERM_STATE_BASE: join(owner, 'state'), TMUX_TMPDIR: owner, THROUGHLINE_BIN: join(owner, 'throughline'),
      DOCKER_CONFIG: join(owner, '.docker'), KUBECONFIG: join(owner, '.kube', 'config'), GOOGLE_APPLICATION_CREDENTIALS: join(owner, 'gcp.json'),
      SSH_AUTH_SOCK: join(owner, 'agent.sock'), GIT_TEMPLATE_DIR: join(owner, 'git-template'), GIT_SSH_COMMAND: join(owner, 'ssh'),
      GIT_ASKPASS: join(owner, 'askpass'), GIT_AUTHOR_NAME: `${mark}-author`, GIT_COMMITTER_NAME: `${mark}-committer`, GIT_DIR: join(owner, 'git-dir'),
      // 席と系譜
      AITERM_SESSION_ID: mark, AITERM_AGENT_SESSION_ID: mark, AITERM_AGENT_ROLE: mark, AITERM_AGENT_LINEAGE: `host-root>claude:${mark}`,
      AITERM_AGENT_LAUNCH_ID: mark, TMUX: `/${mark}/socket,1,0`, TMUX_PANE: mark, BELLTEAM_ROOT: owner, BELLTEAM_HOME: owner,
      CLAUDE_CODE_MESSAGING_SOCKET: join(owner, 'cc.sock'), CLAUDE_CODE_SESSION_ID: mark,
      // 鍵（形の違う名前を混ぜる。残す接頭辞の付いた名前も入れる）
      ...Object.fromEntries(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'CODEX_API_KEY', 'TYPESAFE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN',
        'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AZURE_CLIENT_SECRET', 'OP_SESSION_owner',
        'OP_SERVICE_ACCOUNT_TOKEN', 'CLOUDFLARE_API_TOKEN', 'DATABASE_URL', 'PGPASSWORD', 'BELLTEAM_BUGHUB_KEY', 'CLAUDE_CODE_MESSAGING_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN', 'SEAT_FIXTURE_CREDENTIALS', 'SEAT_FIXTURE_CREDENTIAL', 'SEAT_FIXTURE_AUTH', 'GITHUB_APP_PRIVATE_KEY',
        'RUNNER_REGISTRATION_TOKEN', 'AITERM_TEST_OWNER_SECRET', 'NODE_FIXTURE_PASSWD'].map(key => [key, `${mark}-${key}`])),
    };
    const moduleUrl = file => JSON.stringify(new URL(file, import.meta.url).href);
    const report = `
      const os = await import('node:os');
      const { spawnSync } = await import('node:child_process');
      const { realCodexHome } = await import(${moduleUrl('../dist/harnesses/codex.js')});
      const { realGrokHome } = await import(${moduleUrl('../dist/harnesses/grok.js')});
      const { claudeConfigDir } = await import(${moduleUrl('../dist/harnesses/claude.js')});
      const { runtimeStateBase } = await import(${moduleUrl('../dist/state-root.js')});
      const git = (...args) => { const result = spawnSync('git', args, { encoding: 'utf8' }); return result.error ? null : result.stdout; };
      console.log(JSON.stringify({
        leaked: Object.entries(process.env).filter(([, value]) => value.includes(${JSON.stringify(mark)})).map(([key]) => key).sort(),
        kept: process.env.AITERM_TEST_CODEX_BINARY ?? null,
        temp: process.env.TEMP, home: process.env.HOME, osHome: os.homedir(),
        places: { codex: realCodexHome(), grok: realGrokHome(), claude: claudeConfigDir(), state: runtimeStateBase(), xdg: process.env.XDG_CONFIG_HOME,
          gh: process.env.GH_CONFIG_DIR, npmrc: process.env.npm_config_userconfig, npmCache: process.env.npm_config_cache },
        git: { version: git('--version'), global: git('config', '--global', '--list'), helper: git('config', '--get-all', 'credential.helper'),
          name: git('config', '--get', 'user.name'), hooks: git('config', '--get', 'core.hooksPath'), template: git('config', '--get', 'init.templateDir') },
      }));
    `;
    try {
      const result = spawnSync(process.execPath, preload
        ? ['--import', new URL('./seat-env.mjs', import.meta.url).href, '--input-type=module', '-e', report]
        : ['--input-type=module', '-e', `import ${moduleUrl('./seat-env.mjs')};\n${report}`],
      { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...inherited, AITERM_TEST_CODEX_BINARY: 'kept-for-real-harness-tests' } });
      assert.equal(result.status, 0, result.stderr);
      const data = JSON.parse(result.stdout);
      assert.deepEqual(data.leaked, ['USERPROFILE']);
      assert.equal(data.kept, 'kept-for-real-harness-tests', '利用者が意図して渡す実物の試験の口（AITERM_TEST_）は残る');
      assert.equal(data.home, join(data.temp, 'home'));
      if (process.platform !== 'win32') assert.equal(data.osHome, data.home);
      for (const [name, place] of Object.entries(data.places)) {
        assert.ok(place.startsWith(data.temp), `${name} が試験の置き場の外: ${place}`);
        assert.ok(!place.includes(mark), `${name} が親の置き場: ${place}`);
      }
      if (data.git.version !== null) {
        assert.equal(data.git.global, '', '利用者のgitの設定を読まない');
        assert.equal(data.git.name, '');
        assert.equal(data.git.helper.split(/\r?\n/).slice(0, -1).at(-1), '', '認証の補助は、最後に空で上書きされている');
        assert.ok(!data.git.helper.includes('owner-helper'));
        // hookの置き場とひな形は、端末全体の設定に何が書かれていても、試験の置き場の中の空の場所。
        for (const place of [data.git.hooks, data.git.template]) assert.ok(place.trim().startsWith(data.temp.replace(/\\/g, '/')), `gitの場所が試験の置き場の外: ${place}`);
      }
      assert.deepEqual(snapshot(), before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// `scripts/verify-release-commit.test.mjs`は、gitでrepositoryを作り、commitし、手元のremoteへpushする。
// 親が、偽のgitの設定（利用者の設定のfileと環境の両方でhookの置き場、repositoryのひな形のhook、名前）を持っていても、
// 入口を通らずに流されたこの試験は、それを使わない。hookは、走ると目印のfileへ名前を書く。本物の設定は使わない。
test('gitを呼ぶ試験は、入口を通らずに流されても、親と端末全体のgitの設定のhookを使わない', {
  skip: spawnSync('git', ['--version']).status === 0 ? false : 'git 未インストール',
}, () => {
  const tree = fileURLToPath(new URL('..', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'seat-git-'));
  const owner = join(root, 'owner-production');
  const ran = join(root, 'ran');
  const hook = name => `#!/bin/sh\necho ${name} >> '${ran.replace(/\\/g, '/')}'\n`;
  const slash = file => file.replace(/\\/g, '/');
  for (const directory of [join(owner, 'hooks'), join(owner, 'template', 'hooks')]) {
    mkdirSync(directory, { recursive: true });
    for (const name of ['pre-commit', 'commit-msg', 'post-commit', 'pre-push']) writeFileSync(join(directory, name), hook(name), { mode: 0o755 });
  }
  writeFileSync(join(owner, '.gitconfig'), `[core]\n\thooksPath = ${slash(join(owner, 'hooks'))}\n[init]\n\ttemplateDir = ${slash(join(owner, 'template'))}\n`
    + '[user]\n\tname = owner-name\n\temail = owner@example.invalid\n');
  const { NODE_TEST_CONTEXT: _context, ...inherited } = process.env;
  const env = { ...inherited, HOME: owner, USERPROFILE: owner, GIT_CONFIG_GLOBAL: join(owner, '.gitconfig'), GIT_TEMPLATE_DIR: join(owner, 'template'),
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: slash(join(owner, 'hooks')),
    GIT_AUTHOR_NAME: 'owner-author', GIT_COMMITTER_NAME: 'owner-committer' };
  try {
    // 前提の確かめ: この偽の設定は、前処理を通らないgitには効く（hookが走る）。
    const plain = join(root, 'plain');
    mkdirSync(plain);
    const git = (...args) => spawnSync('git', args, { cwd: plain, encoding: 'utf8', timeout: 30000, env });
    assert.equal(git('init').status, 0);
    const committed = git('commit', '--allow-empty', '-m', 'owner hook check');
    assert.equal(committed.status, 0, committed.stderr);
    assert.match(readFileSync(ran, 'utf8'), /pre-commit/, '偽のhookが効いていない（確かめにならない）');
    rmSync(ran);

    const result = spawnSync(process.execPath, ['--test', 'scripts/verify-release-commit.test.mjs'], { cwd: tree, encoding: 'utf8', timeout: 120000, env });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(existsSync(ran), false, `親のhookが走った: ${existsSync(ran) ? readFileSync(ran, 'utf8') : ''}`);

    // 端末全体の設定（/etc/gitconfigに当たるfile）にhookの置き場とひな形が書かれている端末に見立てる。前処理は端末全体の設定を外さないが、
    // この2つは試験専用の空の場所で上書きするので、前処理を通ったprocessのgitは、そのhookを走らせない。
    // GIT_CONFIG_SYSTEMは、親から継ぐと前処理が外す。子が前処理の後で立てて、端末全体の設定のfileを差し替える。
    const probe = `
      import ${JSON.stringify(new URL('./seat-env.mjs', import.meta.url).href)};
      import { spawnSync } from 'node:child_process';
      import { mkdirSync } from 'node:fs';
      import { join } from 'node:path';
      process.env.GIT_CONFIG_SYSTEM = process.env.AITERM_TEST_SYSTEM_GITCONFIG;
      const work = join(process.env.TEMP, 'system-hooks');
      mkdirSync(work);
      const git = (...args) => spawnSync('git', args, { cwd: work, encoding: 'utf8', timeout: 30000 });
      const steps = [git('init'), git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-m', 'x')];
      console.log(JSON.stringify({ status: steps.map(step => step.status), stderr: steps.map(step => step.stderr),
        system: git('config', '--system', '--get', 'core.hooksPath').stdout.trim(), effective: git('config', '--get', 'core.hooksPath').stdout.trim() }));
    `;
    const system = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 60000,
      env: { ...inherited, AITERM_TEST_SYSTEM_GITCONFIG: join(owner, '.gitconfig') } });
    assert.equal(system.status, 0, system.stderr);
    const seen = JSON.parse(system.stdout);
    assert.deepEqual(seen.status, [0, 0], seen.stderr.join('\n'));
    assert.equal(seen.system, slash(join(owner, 'hooks')), '端末全体の設定に見立てたfileが読まれていない（確かめにならない）');
    assert.notEqual(seen.effective, seen.system);
    assert.equal(existsSync(ran), false, `端末全体の設定のhookが走った: ${existsSync(ran) ? readFileSync(ran, 'utf8') : ''}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 一般の試験は、端末に入っている本物のharnessを起こさない。親は、harnessが入っている端末に見立てた偽物を、製品が探す3つの場所
// （名指しの変数・homeの決まった場所・PATH）の全部に持っている。偽物は、起きると目印のfileへ1行書く。
// 前処理を通ったprocessでは、(1) 製品の探し方が4つとも試験の置き場の中の「断る偽物」を返す、(2) 名指しの変数を外して探しても同じ、
// (3) 返った物を起こしても、親の偽物は1つも起きない、(4) 起こした事が、processの終わりに失敗として出る。
for (const [label, preload] of [['入口（--import）', true], ['最初のimportだけ', false]]) {
  test(`端末に入っているharnessを、試験のprocessは起こさない: ${label}`, () => {
    const windows = process.platform === 'win32';
    const root = mkdtempSync(join(tmpdir(), 'seat-harness-'));
    const owner = join(root, 'owner-production');
    const ran = join(root, 'ran');
    const installed = (file) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, file.endsWith('.cmd') ? `@echo off\r\n>>"${ran}" echo ran\r\n` : `#!/bin/sh\necho ran >> '${ran.replace(/\\/g, '/')}'\n`, { mode: 0o755 });
      return file;
    };
    const names = ['claude', 'codex', 'grok', 'cursor-agent', 'agy'];
    for (const name of names) installed(join(owner, 'bin', windows ? `${name}.cmd` : name));
    for (const place of [['.local', 'bin', 'claude'], ['.local', 'bin', 'codex'], ['.local', 'bin', 'cursor-agent'], ['.grok', 'bin', 'grok'], ['.local', 'bin', 'agy']]) installed(join(owner, ...place));
    const variables = ['CLAUDE_BIN', 'CODEX_BIN', 'GROK_BIN', 'CURSOR_AGENT_BIN', 'ANTIGRAVITY_BIN'];
    const inherited = {
      HOME: owner, USERPROFILE: owner, PATH: [join(owner, 'bin'), process.env.PATH].join(windows ? ';' : ':'),
      ...Object.fromEntries(variables.map((variable, index) => [variable, installed(join(owner, 'named', names[index]))])),
    };
    const moduleUrl = file => JSON.stringify(new URL(file, import.meta.url).href);
    // 返った実行ファイルが、子の置き場の中の「断る偽物」かは、子の中で確かめる（置き場は子の終わりに消える。Windowsのpathは書き方が1つでない）。
    const report = `
      const { spawnSync } = await import('node:child_process');
      const { realpathSync } = await import('node:fs');
      const { basename, dirname, join } = await import('node:path');
      const { resolveAgentBin, resolveWinPaneShell } = await import(${moduleUrl('../dist/agent-resolver.js')});
      const kinds = ['claude', 'codex', 'grok', 'cursor', 'antigravity'];
      const real = (file) => { try { return realpathSync.native(file); } catch { return null; } };
      const refusers = real(join(process.env.TEMP, 'no-harness'));
      const resolve = (kind) => { try { return resolveAgentBin(kind); } catch (error) { return 'error: ' + error.message; } };
      const place = (file) => file === null || file.startsWith('error: ') ? file
        : (refusers !== null && real(dirname(file)) === refusers ? 'refuser:' : 'outside:' + dirname(file) + ':') + basename(file);
      const named = kinds.map(resolve);
      // 拡張子の無いscriptは、Windowsでは席のshell（Git Bash）が動かす。
      const started = process.env.AITERM_TEST_START_HARNESS !== '1' ? [] : named.map(bin => (process.platform === 'win32'
        ? spawnSync(resolveWinPaneShell('bash'), [bin, '--version'], { encoding: 'utf8', timeout: 20000 })
        : spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20000 })).status);
      for (const variable of ${JSON.stringify(variables)}) delete process.env[variable];
      console.log(JSON.stringify({ named: named.map(place), started, searched: kinds.map(resolve).map(place) }));
    `;
    const run = start => spawnSync(process.execPath, preload
      ? ['--import', new URL('./seat-env.mjs', import.meta.url).href, '--input-type=module', '-e', report]
      : ['--input-type=module', '-e', `import ${moduleUrl('./seat-env.mjs')};\n${report}`],
    { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...inherited, AITERM_TEST_START_HARNESS: start ? '1' : '0' } });
    try {
      const resolved = run(false);
      assert.equal(resolved.status, 0, resolved.stderr);
      assert.doesNotMatch(resolved.stderr, /偽物を立てずに/, '探しただけでは、失敗にならない');
      const data = JSON.parse(resolved.stdout);
      assert.deepEqual(data.named, names.map(name => `refuser:${name}`));
      // Windowsで変数を外すと、Codexは.cmdから本体を探して断り（起きない）、Cursorは利用者フォルダ（LOCALAPPDATA。差し替えない）の決まった場所を先に見る。
      // Cursor/Antigravityのこの道は、前処理では塞げない。変数を外す試験が、LOCALAPPDATAを自分で立てる。
      if (windows) {
        assert.equal(data.searched[0], 'refuser:claude.cmd');
        assert.match(data.searched[1], /^error: Cannot resolve the Windows native codex\.exe/);
        assert.equal(data.searched[2], 'refuser:grok.cmd');
      } else {
        assert.deepEqual(data.searched, data.named);
      }

      const started = run(true);
      assert.equal(started.status, 1, '断った事が、processの失敗として出る');
      assert.deepEqual(JSON.parse(started.stdout).started, names.map(() => 97));
      assert.match(started.stderr, /偽物を立てずにharnessを起こそうとしました/);
      for (const name of names) assert.match(started.stderr, new RegExp(`^  ${name} --version$`, 'm'));
      assert.equal(existsSync(ran), false, `親の偽物が起きた: ${existsSync(ran) ? readFileSync(ran, 'utf8') : ''}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// 引数が空の`node --test`は、file systemの根から試験fileを拾う。入口から起こした走者がよその試験fileを拾っても、動かさない。
test('走者の子は、この作業ツリーの外の試験fileを流さない', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-foreign-'));
  const mark = join(root, 'ran');
  const foreign = join(root, 'foreign.test.mjs');
  writeFileSync(foreign, `import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.AITERM_TEST_FOREIGN_MARK, 'ran');\n`);
  // この試験も走者の子なので、走者の子の印を継いでいる。印を外して、新しい走者として起こす。
  const { NODE_TEST_CONTEXT: _context, ...environment } = process.env;
  const env = { ...environment, AITERM_TEST_FOREIGN_MARK: mark };
  try {
    // 前処理が無ければ、このfileは動く（下で「動かなかった」と言うための確かめ）。
    assert.equal(spawnSync(process.execPath, ['--test', foreign], { encoding: 'utf8', timeout: 30000, env }).status, 0);
    assert.equal(existsSync(mark), true);
    rmSync(mark);
    const result = spawnSync(process.execPath, ['--import', new URL('./seat-env.mjs', import.meta.url).href, '--test', foreign],
      { encoding: 'utf8', timeout: 30000, env });
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(mark), false, 'よその試験fileが動いた');
    assert.match(result.stdout + result.stderr, /この作業ツリーの外の試験fileは流しません/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CIの入口は、空の名前や試験fileでない名前を、組む前に断る', () => {
  const tree = fileURLToPath(new URL('..', import.meta.url));
  for (const files of ['[""]', '["/"]', '["test"]', '["test/../../outside.test.mjs"]', '["test/no-such-file.test.mjs"]', '["test/seat-env.mjs"]', '[]']) {
    const result = spawnSync(process.execPath, ['scripts/run-product-ci-tests.mjs'], { cwd: tree, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, PRODUCT_CI_TEST_SCOPE: 'selected', PRODUCT_CI_TEST_FILES: files } });
    assert.equal(result.status, 1, `${files}: ${result.stdout}`);
    assert.match(result.stderr, /PRODUCT_CI_TEST_FILES が不正です/, files);
    assert.doesNotMatch(result.stdout, /tmux|psmux/, `${files}: 断る前に先へ進んだ`);
  }
});

// CIの入口は、端末全体のgitの設定にhookの置き場・ひな形が在るかを確かめられない時（gitが起きない、異常終了する）、何も起こさずに落ちる。
// 入口の写しを、一時の場所へ置いて流す。組む・前提の確かめ・試験の代わりに「起きた」と書くだけのfileを並べてあり、
// 入口が先へ進むと目印のfileに名前が残る（本物のdistは消させない）。
test('CIの入口は、端末全体のgitの設定を確かめられない時、組む前に落ちる。値は記録へ出さない', () => {
  const tree = fileURLToPath(new URL('..', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'seat-ci-'));
  const launched = join(root, 'launched');
  const work = join(root, 'work');
  const module = name => `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(launched)}, ${JSON.stringify(`${name}\n`)});\n`;
  for (const [file, body] of [
    ['scripts/run-product-ci-tests.mjs', readFileSync(join(tree, 'scripts', 'run-product-ci-tests.mjs'), 'utf8')],
    ['scripts/run-seat-tests.mjs', readFileSync(join(tree, 'scripts', 'run-seat-tests.mjs'), 'utf8')],
    ['scripts/macos-ci-tests.mjs', readFileSync(join(tree, 'scripts', 'macos-ci-tests.mjs'), 'utf8')],
    ['.testgate-mac.json', readFileSync(join(tree, '.testgate-mac.json'), 'utf8')],
    ['scripts/clean-build.mjs', module('clean-build')],
    // 拡張子の無いfileは、CommonJSとして読まれる。
    ['node_modules/typescript/bin/tsc', `require('node:fs').appendFileSync(${JSON.stringify(launched)}, 'tsc\\n');\n`],
    ['scripts/copy-machines.mjs', module('copy-machines')],
    ['test/seat-env.mjs', ''],
    ['test/seat-env.test.mjs', module('test')],
  ]) {
    mkdirSync(dirname(join(work, file)), { recursive: true });
    writeFileSync(join(work, file), body);
  }
  const { NODE_TEST_CONTEXT: _context, ...inherited } = process.env;
  const entry = (scope, env) => spawnSync(process.execPath, ['scripts/run-product-ci-tests.mjs'], { cwd: work, encoding: 'utf8', timeout: 60000,
    env: { ...inherited, ...env, PRODUCT_CI_TEST_SCOPE: scope, PRODUCT_CI_TEST_FILES: '["test/seat-env.test.mjs"]' } });
  const started = () => (existsSync(launched) ? readFileSync(launched, 'utf8').trim().split('\n') : []);
  // gitの代わりに置く偽物（POSIX）。Windowsは、shellを通さない起動が.exeしか見つけないので、偽物を置く場面は流さない。
  // 偽物はPATHの先頭へ足す。端末の本体（tmux）は見えたままなので、入口がgitの確かめで止まらなければ、組む所まで進む。
  const fakeGit = (name, body) => {
    const directory = join(root, name);
    mkdirSync(directory);
    writeFileSync(join(directory, 'git'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return `${directory}:${process.env.PATH}`;
  };
  const empty = join(root, 'no-git');
  mkdirSync(empty);
  try {
    // 前提の確かめ: 本物のgitでは、入口は先へ進み、並べたfileが起きる（この置き方で、起きた事が分かる）。
    const usual = entry('metadata', {});
    assert.deepEqual(started().slice(0, 4), ['clean-build', 'tsc', 'copy-machines', 'test'], usual.stdout + usual.stderr);
    assert.match(usual.stdout, /^git system core\.hooksPath: (?:set|unset)$/m);
    assert.match(usual.stdout, /^git system init\.templateDir: (?:set|unset)$/m);
    rmSync(launched);

    const cases = [['gitが見つからない', { PATH: empty }, /unknown \(ENOENT\)/]];
    if (process.platform !== 'win32') {
      cases.push(['gitが異常終了する', { PATH: fakeGit('broken-git', 'echo "fatal: bad config" >&2; exit 128') }, /unknown \(exit 128\)/]);
      cases.push(['gitが信号で止まる', { PATH: fakeGit('killed-git', 'kill -9 $$') }, /unknown \(signal SIGKILL\)/]);
    }
    for (const [label, env, reason] of cases) {
      for (const scope of ['all', 'selected', 'metadata']) {
        const result = entry(scope, env);
        assert.notEqual(result.status, 0, `${label}・${scope}: 落ちていない`);
        assert.match(result.stdout, reason, `${label}・${scope}`);
        assert.match(result.stderr, /端末全体のgitの設定（core\.hooksPath）の有無を確かめられません/, `${label}・${scope}`);
        assert.deepEqual(started(), [], `${label}・${scope}: 落ちる前に先へ進んだ`);
        assert.doesNotMatch(result.stdout, /tmux|psmux/, `${label}・${scope}: 落ちる前に先へ進んだ`);
      }
    }
    // 設定が在る時（終了コード0）は「set」とだけ出し、gitが返した値は記録へ出さない。
    if (process.platform !== 'win32') {
      const result = entry('metadata', { PATH: fakeGit('set-git', 'echo /owner-production/secret-hooks; exit 0') });
      assert.match(result.stdout, /^git system core\.hooksPath: set$/m);
      assert.match(result.stdout, /^git system init\.templateDir: set$/m);
      assert.doesNotMatch(result.stdout + result.stderr, /secret-hooks/);
      assert.deepEqual(started().slice(0, 1), ['clean-build'], '有無が分かった時は先へ進む');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// CIのrunnerの利用者が替わっても、homeに何が入っていても、同じ結果にする（ADR 0121）。
test('試験入口は、動かす利用者のhomeの代わりに、置き場の中の空のhomeを渡す', {
  skip: process.platform === 'win32' ? 'Windowsは利用者フォルダを差し替えない' : false,
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-home-'));
  const owner = join(root, 'owner-home');
  mkdirSync(join(owner, '.config'), { recursive: true });
  try {
    const result = spawnSync(process.execPath, ['--import', new URL('./seat-env.mjs', import.meta.url).href,
      '--input-type=module', '-e', `
        import { readdirSync } from 'node:fs';
        import { homedir } from 'node:os';
        console.log(JSON.stringify({ home: process.env.HOME, os: homedir(), temp: process.env.TEMP,
          entries: readdirSync(process.env.HOME),
          xdg: ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME'].map(key => process.env[key] ?? null) }));
      `], { encoding: 'utf8', timeout: 10000, env: {
      ...process.env, HOME: owner, XDG_CONFIG_HOME: join(owner, '.config'), XDG_STATE_HOME: join(owner, 'state'),
      XDG_DATA_HOME: join(owner, 'data'), XDG_CACHE_HOME: join(owner, 'cache'),
    } });
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.home, join(data.temp, 'home'));
    assert.equal(data.os, data.home, 'OSのhomeの問い合わせも同じ場所を返す');
    assert.deepEqual(data.entries, []);
    assert.deepEqual(data.xdg, [join(data.home, '.config'), join(data.home, '.local', 'state'), join(data.home, '.local', 'share'), join(data.home, '.cache')]);
    assert.equal(existsSync(data.home), false, '置き場ごと、processの終わりに消える');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 前処理つきのprocessが、自分の置き場にsocketを開くprocessを1つ起こす。
// leave='live'ならそのprocessを残して終わり、'dead'なら強制終了してsocketのfileだけを残して終わる。
function runWithSocket(leave) {
  const result = spawnSync(process.execPath, ['--import', new URL('./seat-env.mjs', import.meta.url).href,
    '--input-type=module', '-e', `
      import { spawn } from 'node:child_process';
      import { once } from 'node:events';
      import { join } from 'node:path';
      const file = join(process.env.TMPDIR, 'server', 'test.sock');
      const listener = spawn(process.execPath, ['-e', \`
        const fs = require('node:fs');
        fs.mkdirSync(require('node:path').dirname(process.argv[1]), { recursive: true });
        require('node:net').createServer().listen(process.argv[1], () => fs.writeSync(1, 'ready'));
      \`, file], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
      await once(listener.stdout, 'data');
      if (process.env.AITERM_TEST_SEAT_LEAVE === 'dead') {
        listener.kill('SIGKILL');
        await once(listener, 'exit');
      } else {
        listener.stdout.destroy();
        listener.unref();
      }
      console.log(JSON.stringify({ root: process.env.TMPDIR, file, listener: listener.pid }));
    `], { encoding: 'utf8', timeout: 20000, env: { ...process.env, AITERM_TEST_SEAT_LEAVE: leave } });
  assert.equal(result.status, 0, result.stderr);
  return { ...JSON.parse(result.stdout), stderr: result.stderr };
}

test('終わったserverのsocketだけが残った置き場は消す', { skip: process.platform === 'win32' }, () => {
  const data = runWithSocket('dead');
  assert.equal(existsSync(data.root), false);
  assert.equal(data.stderr, '');
});

test('生きたserverのsocketが残った置き場は消さず、場所を知らせる', { skip: process.platform === 'win32' }, () => {
  const data = runWithSocket('live');
  try {
    assert.equal(existsSync(data.file), true);
    assert.match(data.stderr, /試験の置き場を消しません/);
    assert.ok(data.stderr.includes(data.file), data.stderr);
  } finally {
    try { process.kill(data.listener, 'SIGKILL'); } catch { /* 既に終了 */ }
    rmSync(data.root, { recursive: true, force: true });
  }
});
