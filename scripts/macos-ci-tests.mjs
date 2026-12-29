// macos-native の全テスト(scope=all)は、macOSでしか確かめられない試験だけを流す。OSに依らない試験は linux-workstation の全件が持つ。
// 流すのは、実際のmacOSのps・tmux・seatbelt・socketの置き場・導入の経路に触れる試験。test/seat-env.test.mjs は入口が先に流す。
export const MACOS_TEST_FILES = Object.freeze([
  'smoke',
  'process-start', 'process-runtime', 'process-probe-error', 'process-tree-stop', 'own-exec-processes', 'agent-fork',
  'darwin-async-ps', 'darwin-creation-births',
  'tmux-runtime', 'tmux-utf8-flag', 'core-tmux', 'pty-observation', 'pane-input-outcome', 'core-pure',
  'failed-resume-settings-core', 'resume-checkpoint',
  'sock-dir', 'sockdir-fresh', 'state-root-durable',
  'setup-platform', 'setup-codex-relay', 'codex-relay-login',
  'runtime-error-store', 'runtime-error-store-lifecycle',
].map((name) => `test/${name}.test.mjs`));

/** scope=all で流す試験を絞る時はその一覧、全件を流す時は null。PRODUCT_CI_MACOS_FULL=1 はmacOSでも全件にする。 */
export function narrowedTestFiles(platform, env) {
  return platform === 'darwin' && env.PRODUCT_CI_MACOS_FULL !== '1' ? MACOS_TEST_FILES : null;
}
