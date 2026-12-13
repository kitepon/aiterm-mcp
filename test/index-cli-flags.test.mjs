import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const { version } = createRequire(import.meta.url)("../package.json");

test("--version/-v/--help/-hはstdinを待たず、stdout出力で直ちに終了コード0", () => {
  for (const [flag, expected] of [
    ["--version", version], ["-v", version],
    ["--help", `aiterm-mcp ${version} (stdio MCP server)\nUsage: aiterm-mcp [--private-env-stdin | --version | --help]`],
    ["-h", `aiterm-mcp ${version} (stdio MCP server)\nUsage: aiterm-mcp [--private-env-stdin | --version | --help]`],
  ]) {
    // stdinは開いたまま閉じない: 待つ実装ならtimeoutで落ちる
    const run = spawnSync(process.execPath, ["dist/index.js", flag], { encoding: "utf8", timeout: 20_000, stdio: ["pipe", "pipe", "pipe"] });
    assert.equal(run.status, 0, flag);
    assert.equal(run.stdout.trim(), expected, flag);
  }
});
