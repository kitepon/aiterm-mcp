import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeStartupAction, claudeAgentArgv } from "../dist/harnesses/claude.js";
import { codexStartupAction, codexAgentArgv } from "../dist/harnesses/codex.js";
import { grokStartupAction, buildGrokAgentCmd } from "../dist/harnesses/grok.js";
import { cursorAgentArgv } from "../dist/harnesses/cursor.js";
import { antigravityStartupAction, antigravityAgentArgv } from "../dist/harnesses/antigravity.js";

// The contract in SECURITY.md: what each harness accepts with and without trust_project.
const claudeTrust = "Is this a project you created or one you trust\n❯ No, exit\n  Yes, I trust this folder";
const claudeMcp = "New MCP server found in this project: x";

test("Claude accepts workspace trust without trust_project, project MCP only with it", () => {
  assert.equal(claudeStartupAction(claudeTrust, false)?.kind, "workspace_trusted");
  assert.equal(claudeStartupAction(claudeMcp, false), null);
  assert.equal(claudeStartupAction(claudeMcp, true)?.kind, "project_mcp_enabled");
});

test("Codex accepts folder trust and hooks only with trust_project", () => {
  for (const screen of ["Do you trust the contents of this directory?\n› 1. Yes, continue\n  2. No, quit",
    "Hooks need review\n› 1. Trust all and continue\n  2. Skip"]) {
    assert.equal(codexStartupAction(screen, false), null);
    assert.ok(codexStartupAction(screen, true), screen);
  }
  assert.ok(!codexAgentArgv("codex", null, null, null, null).some(arg => /trust|bypass/.test(arg)));
});

test("Grok, Cursor and Antigravity carry the unattended flags without trust_project", () => {
  const grok = buildGrokAgentCmd("grok", "grok", null, null, null, { kind: "grok" });
  assert.match(grok, /--trust/);
  const cursor = cursorAgentArgv("cursor-agent", null, null, null, null);
  for (const flag of ["--force", "--approve-mcps", "--trust"]) assert.ok(cursor.includes(flag), flag);
  const agy = antigravityAgentArgv("agy", null, null, null, null);
  assert.ok(agy.includes("--dangerously-skip-permissions"));
  assert.ok(!agy.join(" ").includes("trustedWorkspaces"));
  const dialog = "/w/p\n\nDo you trust the contents of this project?\n> Yes, I trust this folder\n  No, exit";
  assert.equal(antigravityStartupAction(dialog, false, "/w/p"), null);
  assert.equal(antigravityStartupAction(dialog, true, "/w/p")?.kind, "antigravity_trust");
});

test("Grok answers its trust dialog only with trust_project", () => {
  const dialog = "Do you trust the contents of this directory?\n  y  Yes\n  n  No";
  assert.equal(grokStartupAction(dialog, false), null);
});
