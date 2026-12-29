import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// The fake harness stays alive while its child shell renders controlled panels.
// Match that shell to the renderer below, including native Windows PowerShell 7.
// SaveNothing: PSReadLine neither reads nor writes the account-wide ConsoleHost_history.txt, whose "used by another process"
// error lands below the prompt and breaks readiness (run 52477812220). Its path comes from the Known Folder, so it is not moved per test.
export const agentFixtureShellCommand = process.platform === 'win32'
  ? "pwsh -NoLogo -NoProfile -NoExit -Command 'Set-PSReadLineOption -HistorySaveStyle SaveNothing'"
  : '/bin/sh -i';

export function agentFixturePrint(text) {
  if (process.platform === 'win32') {
    return `[Console]::Write([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text).toString('base64')}')))`;
  }
  const escaped = text.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t");
  return "printf '%b' '" + escaped.replaceAll("'", "'\\''") + "'";
}

// The argv printer's child renderer must own an input prompt before control text.
export function agentFixtureShellReady(screen, marker) {
  const lines = screen.trimEnd().split(/\r?\n/);
  return lines.includes(marker) && /^PS [^\r\n]*>\s*$/.test(lines.at(-1) ?? '');
}

// The wait only detects a fixture that never boots; it does not time the product. The Windows fixture chain (pwsh pane shell -> Git bash -> msys bash -> pwsh)
// took 5.9-10.5 s to boot under the parallel full suite (run 49095807420), so Windows callers pass this larger budget; the default stays 5 s.
export const agentFixtureShellBudgetMs = process.platform === 'win32' ? 30_000 : 5_000;

export async function waitAgentFixtureShell(readScreen, marker, budgetMs = 5000) {
  const started=performance.now();
  for (;;) {
    const screen=await readScreen();
    const remaining=budgetMs-(performance.now()-started);
    if(remaining<=0)return {ready:false,timeout:0};
    if(agentFixtureShellReady(screen,marker))return {ready:true,timeout:remaining/1000};
    await new Promise(resolve=>setTimeout(resolve,Math.min(50,remaining)));
  }
}
