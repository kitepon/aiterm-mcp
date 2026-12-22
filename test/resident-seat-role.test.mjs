import "./seat-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { agentEventPath, agentMetadataPath, subagentInstruction, writeAgentMetadata } from "../dist/agent-shared.js";
import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import { claudeAgentArgv } from "../dist/harnesses/claude.js";
import { codexAgentArgv } from "../dist/harnesses/codex.js";
import { grokAgentArgv } from "../dist/harnesses/grok.js";
import { cursorLineagePreface } from "../dist/harnesses/cursor.js";
import { openAgentWithInitialPrompt } from "../dist/core.js";

function baseMeta(overrides = {}) {
  return {
    schema: "aiterm.agent-metadata.v1",
    kind: "claude",
    aiterm_session: "seat-kiro",
    launch_id: "0123456789abcdef0123456789abcdef",
    vendor_session_id: "11111111-2222-4333-8444-555555555555",
    cwd: "/tmp",
    created_at: "2026-11-30T13:40:00.000Z",
    initial_prompt: "none",
    hook_route: "shared_claude_settings",
    agent_role: "subagent",
    parent_session_id: "host-root",
    delegation_depth: 1,
    lineage: "host-root>claude:seat-kiro",
    delegation_allowed: true,
    node_platform: "linux",
    claude_settings: "/tmp/settings.json",
    ...overrides,
  };
}

test("subagentInstruction keeps standalone delegated default and separates top-level resident from nested children", () => {
  // 1. Standalone default (seat_role omitted or "delegated")
  const defaultText = subagentInstruction(baseMeta());
  assert.match(defaultText, /You are a sub-agent launched by aiterm, not the root agent\./);
  assert.match(defaultText, /Keep ownership of the task and return the result to the parent\./);
  assert.doesNotMatch(defaultText, /seat_role=resident/);
  assert.equal(subagentInstruction(baseMeta({ seat_role: "delegated" })), defaultText);

  // 2. Top-level host-managed resident (host-root / depth 1)
  const residentText = subagentInstruction(baseMeta({ seat_role: "resident" }));
  assert.doesNotMatch(residentText, /not the root agent/);
  assert.doesNotMatch(residentText, /return the result to the parent/i);
  assert.match(residentText, /AITERM_AGENT_LAUNCH_ID=0123456789abcdef0123456789abcdef/);
  assert.match(residentText, /role=subagent/);
  assert.match(residentText, /seat_role=resident/);
  assert.match(residentText, /parent_session_id=host-root/);
  assert.match(residentText, /delegation_depth=1/);
  assert.match(residentText, /lineage=host-root>claude:seat-kiro/);
  assert.match(residentText, /delegation_allowed=true/);
  assert.match(residentText, /Follow the caller's \(host's\) rules/);
  assert.match(residentText, /create a self-replication loop/);

  // 3. Real nested delegated child (depth >= 2) ALWAYS gets full delegated report-to-parent wording
  const nestedText = subagentInstruction(baseMeta({
    seat_role: "resident",
    parent_session_id: "seat-kiro",
    delegation_depth: 2,
    lineage: "host-root>claude:seat-kiro>codex:child-1",
  }));
  assert.match(nestedText, /You are a sub-agent launched by aiterm, not the root agent\./);
  assert.match(nestedText, /Keep ownership of the task and return the result to the parent\./);
  assert.doesNotMatch(nestedText, /seat_role=resident/);
});

test("resident seat_role applies across Claude, Codex, Grok, Cursor, and Antigravity SessionStart hook", () => {
  const claudeArgv = claudeAgentArgv("claude", null, null, null, baseMeta({ seat_role: "resident" }));
  const claudeSys = claudeArgv[claudeArgv.indexOf("--append-system-prompt") + 1];
  assert.match(claudeSys, /seat_role=resident/);
  assert.doesNotMatch(claudeSys, /return the result to the parent/i);
  assert.match(claudeSys, /For long text that gets wrapped as a paste/);

  const codexArgv = codexAgentArgv("codex", null, null, null, baseMeta({
    kind: "codex", hook_route: "shared_codex_home", lineage: "host-root>codex:seat-kiro", seat_role: "resident",
  }));
  const codexDev = codexArgv.find(a => a.startsWith("developer_instructions="));
  assert.ok(codexDev);
  assert.match(codexDev, /seat_role=resident/);
  assert.doesNotMatch(codexDev, /return the result to the parent/i);

  const grokArgv = grokAgentArgv("grok", "grok", null, null, null, baseMeta({
    kind: "grok", hook_route: "shared_grok_home", lineage: "host-root>grok:seat-kiro", seat_role: "resident",
  }));
  const grokRules = grokArgv[grokArgv.indexOf("--rules") + 1];
  assert.match(grokRules, /seat_role=resident/);
  assert.doesNotMatch(grokRules, /return the result to the parent/i);

  const cursorPreface = cursorLineagePreface(baseMeta({
    kind: "cursor", hook_route: "shared_cursor_home", lineage: "host-root>cursor:seat-kiro", seat_role: "resident",
  }));
  assert.match(cursorPreface, /seat_role=resident/);
  assert.doesNotMatch(cursorPreface, /return the result to the parent/i);

  // Official Antigravity SessionStart hook (used by both antigravity-cli and antigravity-machine agy acp)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-resident-agy-"));
  const prevBase = process.env.AITERM_STATE_BASE;
  process.env.AITERM_STATE_BASE = path.join(tmp, "state");
  try {
    const agyHome = path.join(tmp, "agy-home");
    const cwd = path.join(tmp, "work");
    const convId = "11111111-2222-4333-8444-555555555555";
    const transcript = path.join(agyHome, "brain", convId, ".system_generated", "logs", "transcript.jsonl");
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    const agyMeta = baseMeta({
      kind: "antigravity",
      aiterm_session: "seat-agy",
      event_file: agentEventPath("seat-agy", "0123456789abcdef0123456789abcdef"),
      hook_route: "shared_antigravity_home",
      lineage: "host-root>antigravity:seat-agy",
      antigravity_home: agyHome,
      cwd,
      seat_role: "resident",
    });
    const metaPath = agentMetadataPath("seat-agy", agyMeta.launch_id);
    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    fs.writeFileSync(metaPath, JSON.stringify(agyMeta));
    const hook = spawnSync(process.execPath, [path.resolve("dist/antigravity-hook.js"), "SessionStart"], {
      input: JSON.stringify({ conversationId: convId, workspacePaths: [cwd], transcriptPath: transcript }),
      encoding: "utf8",
      env: {
        ...process.env,
        AITERM_STATE_BASE: process.env.AITERM_STATE_BASE,
        AITERM_AGENT_KIND: "antigravity",
        AITERM_SESSION_ID: "seat-agy",
        AITERM_AGENT_LAUNCH_ID: agyMeta.launch_id,
      },
    });
    assert.equal(hook.status, 0, hook.stderr);
    const out = JSON.parse(hook.stdout);
    const sysMsg = out?.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";
    assert.match(sysMsg, /seat_role=resident/);
    assert.doesNotMatch(sysMsg, /return the result to the parent/i);

    // Verify loadAgentMetadata preserves seat_role across metadata rewrites (e.g. assertAcpMachineCameUp vendor_session_id bind & resume)
    const reloaded = loadAgentMetadata("seat-agy");
    assert.equal(reloaded.seat_role, "resident");
    writeAgentMetadata({ ...reloaded, vendor_session_id: convId });
    const afterRewrite = loadAgentMetadata("seat-agy");
    assert.equal(afterRewrite.seat_role, "resident");
    assert.equal(afterRewrite.vendor_session_id, convId);
  } finally {
    if (prevBase === undefined) delete process.env.AITERM_STATE_BASE; else process.env.AITERM_STATE_BASE = prevBase;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("openAgentWithInitialPrompt refuses seat_role:resident when launched from a nested subagent", async () => {
  const prev = {
    AITERM_AGENT_ROLE: process.env.AITERM_AGENT_ROLE,
    AITERM_AGENT_SESSION_ID: process.env.AITERM_AGENT_SESSION_ID,
    AITERM_AGENT_DEPTH: process.env.AITERM_AGENT_DEPTH,
    AITERM_AGENT_LINEAGE: process.env.AITERM_AGENT_LINEAGE,
    AITERM_AGENT_DELEGATION_ALLOWED: process.env.AITERM_AGENT_DELEGATION_ALLOWED,
  };
  process.env.AITERM_AGENT_ROLE = "subagent";
  process.env.AITERM_AGENT_SESSION_ID = "parent-seat";
  process.env.AITERM_AGENT_DEPTH = "1";
  process.env.AITERM_AGENT_LINEAGE = "host-root>claude:parent-seat";
  process.env.AITERM_AGENT_DELEGATION_ALLOWED = "true";
  try {
    await assert.rejects(
      () => openAgentWithInitialPrompt("codex", { seat_role: "resident" }),
      /AGENT_LAUNCH_NOT_STARTED/,
    );
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
