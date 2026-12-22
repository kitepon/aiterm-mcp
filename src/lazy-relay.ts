// 中継（mcp-lazy）の見分け（実行ファイルの名前が`mcp-lazy`で始まる）。読み手はsetup-integrationsだけで、
// aiterm-setupが中継で包んだ同じ登録を作り直さないために使う（ADR 0141: process数の数え方は中継の名前に依存しない）。
// setup-integrationsは連携元のprocessへ直接読み込まれるので、ここはnode:pathだけに依存する。
import path from "node:path";

/** 実行ファイルのpathが中継（mcp-lazy）か。名前（basename）が`mcp-lazy`で始まる物。 */
export function lazyRelayExecutable(file: string): boolean {
  return path.posix.basename(file.replace(/\\/g, "/")).toLowerCase().startsWith("mcp-lazy");
}
