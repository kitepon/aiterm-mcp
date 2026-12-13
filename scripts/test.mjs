// `npm test`の入口。既定はtestgateのorigin/main差分実行、TESTGATE_FULL=1か--full、またはtestgate不在なら全件。
// buildは別（npm run build）。CIの全件は product-full-ci.yml / run-product-ci-tests.mjs が明示的に走らせる。
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SEAT = 'scripts/run-seat-tests.mjs';
const ALL = 'test/*.test.mjs'; // 引数にはquote付きglobを渡す。bareなtest/は渡さない

// 実行する命令列を返す純関数（試験はこれを検証する）。envは書き換えず、子へ複製して渡す。
export function testPlan(argv, env, exists = existsSync, node = process.execPath) {
  const testgate = env.TESTGATE_BIN || '/srv/bellteam/shared/tools/testgate/current/bin/testgate.mjs';
  const full = env.TESTGATE_FULL === '1' || argv.includes('--full');
  if (!full && exists(testgate)) {
    return [{
      command: node,
      args: [testgate, 'run', '--base', env.TESTGATE_BASE || 'origin/main', '--', node, SEAT, '--test', ALL],
      // testgateが全件を選んでも既定180秒で切れない上限
      env: { ...env, TESTGATE_FULL_LIMIT_SEC: env.TESTGATE_FULL_LIMIT_SEC || '1700' },
    }];
  }
  return [
    { command: node, args: [SEAT, '--test', 'test/seat-env.test.mjs'], env },
    { command: node, args: [SEAT, '--test', 'scripts/verify-release-commit.test.mjs', ALL], env },
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const { command, args, env } of testPlan(process.argv.slice(2), process.env)) {
    const result = spawnSync(command, args, { stdio: 'inherit', env });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
