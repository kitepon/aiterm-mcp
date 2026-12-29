import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MACOS_TEST_FILES, narrowedTestFiles } from '../scripts/macos-ci-tests.mjs';

test('every macOS CI test file exists and is listed once', () => {
  for (const file of MACOS_TEST_FILES) assert.ok(existsSync(fileURLToPath(new URL(`../${file}`, import.meta.url))), file);
  assert.equal(new Set(MACOS_TEST_FILES).size, MACOS_TEST_FILES.length);
});

test('only darwin is narrowed, and the full override restores every file', () => {
  assert.equal(narrowedTestFiles('darwin', {}), MACOS_TEST_FILES);
  assert.equal(narrowedTestFiles('darwin', { PRODUCT_CI_MACOS_FULL: '' }), MACOS_TEST_FILES);
  assert.equal(narrowedTestFiles('darwin', { PRODUCT_CI_MACOS_FULL: '1' }), null);
  assert.equal(narrowedTestFiles('linux', {}), null);
  assert.equal(narrowedTestFiles('win32', {}), null);
});

test('the weekly run and a manual request ask macOS for every file', async () => {
  const workflow = (name) => readFile(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  assert.match(await workflow('product-full-ci.yml'), /PRODUCT_CI_MACOS_FULL: \$\{\{ \(github\.event_name == 'schedule' \|\| inputs\.macos_full\) && '1' \|\| '' \}\}/u);
  assert.match(await workflow('ci.yml'), /macos_full: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.macos_full \|\| false \}\}/u);
});

test('.testgate-mac.json is the only list, and macos waits for the intake gate and linux', async () => {
  const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.deepEqual(MACOS_TEST_FILES, JSON.parse(await read('.testgate-mac.json')).tests);
  const workflow = await read('.github/workflows/product-full-ci.yml');
  assert.match(workflow, /check-mac-scope --gha-annotations/u);
  const macos = workflow.split('\n  macos:\n')[1].split('\n  gate:\n')[0];
  assert.match(macos, /needs: \[classify, linux\]/u);
  assert.match(macos, /needs\.classify\.outputs\.mac_scope_verified == 'true'/u);
  assert.match(macos, /needs\.linux\.result == 'success'/u);
  assert.match(await read('.github/workflows/ci.yml'), /check-mac-scope --workflows-only --gha-annotations/u);
});
