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
  assert.match(await workflow('product-full-ci.yml'), /PRODUCT_CI_MACOS_FULL: \$\{\{ \(github\.event_name == 'schedule' \|\| inputs\.macos-full\) && '1' \|\| '' \}\}/u);
  assert.match(await workflow('ci.yml'), /macos-full: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.macos_full \|\| false \}\}/u);
});
