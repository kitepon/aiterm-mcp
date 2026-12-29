// macos-native の全テスト(scope=all)は、macOSでしか確かめられない試験だけを流す。OSに依らない試験は linux-workstation の全件が持つ。
// 一覧の正本は .testgate-mac.json。CIの受付（testgate check-mac-scope）も同じfileを読む。test/seat-env.test.mjs は入口が先に流す。
import { readFileSync } from 'node:fs';

export const MACOS_TEST_FILES = Object.freeze(
  JSON.parse(readFileSync(new URL('../.testgate-mac.json', import.meta.url), 'utf8')).tests,
);

/** scope=all で流す試験を絞る時はその一覧、全件を流す時は null。PRODUCT_CI_MACOS_FULL=1 はmacOSでも全件にする。 */
export function narrowedTestFiles(platform, env) {
  return platform === 'darwin' && env.PRODUCT_CI_MACOS_FULL !== '1' ? MACOS_TEST_FILES : null;
}
