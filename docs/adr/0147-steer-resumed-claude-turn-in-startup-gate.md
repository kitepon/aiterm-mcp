# 0147 Steer a resumed Claude turn that the startup gate sees as running

Status: accepted (2026-12-19)

## Evidence
2026-12-19 00:00-00:03Z a pty_send to a resumed claude-machine seat was refused with `AGENT_INPUT_NOT_READY state=busy reason=turn_running` for 100-123 s.
After the restart the resumed Claude continued its interrupted turn by itself: `events.jsonl` was empty and no operation marker existed, so
`dispatchAgentTurnInLock` classed the seat as `claudeColdStart` and used the startup ready gate. Its `selectSteer` called `agentSendTurnRunning`,
which for Claude requires an operation marker (the one thing `claudeColdStart` rules out), so steering was impossible and the send was refused after the ready wait.

## Decision
In the startup gate, a Claude pane whose own observation is `busy` (running-turn marker on screen) selects steer; no operation marker is required.
Other harnesses keep `agentSendTurnRunning`. A fresh seat shows no busy marker before its composer is drawn, so the 2026-09-02 protection
(no paste before the composer) is unchanged: that case stays on the ready wait.

## Contract
view `session_core_send` (../architecture/modules/session-core/module.c4): dispatch -> steer when the startup gate sees a busy Claude pane. Test: `test/core-agent-initial-prompt.test.mjs`
("完了eventも印も無いのに実行中と画面が示すClaudeへは…差し込む"); the cold-start test beside it still passes.
