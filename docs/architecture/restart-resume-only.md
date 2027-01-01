# Resume-only admission on the ordinary launch contact

## Function map

| Function | Owner | Contract |
|---|---|---|
| Prior working selection | Execution/Molly | Existing saved activity selects targets; hibernation alone never proves prior activity |
| Existing agent_launch | Native | Optional require_existing_resume:true requires session_name and no prompt/images/Throughline fork; omitted/false preserves ordinary behavior |
| Locked admission | Native existing agent send lock | Load current saved target/lifecycle/recipe inside lock; absent/invalid/changed/unsupported returns typed unavailable without reaching fresh creation |
| Same-conversation resume | Existing native/harness adapters | Retain all recipe/config/lifecycle guards; eligible Claude/Codex and Antigravity machine recovery; old process survival not required |
| Resume readiness budget | `core.resumeAgentInLock` | Default Codex resume and eligible failed-resume recovery allow50s for native redraw plus stable readiness. Explicit caller deadlines, including0, override it; other harnesses retain30s. This is a readiness phase budget, not a whole-RPC deadline. |
| Actual resume result | Original ordinary caller | Existing launch ready/not_requested on success; actual resume-start uncertainty keeps existing error semantics |

## Data flow

Execution saved prior-working reference -> agent_launch(session_name,harness,require_existing_resume:true,no prompt) -> existing per-session send lock -> current saved eligible recipe. Missing/invalid/unsupported -> isError:true _meta[aiterm/resume_unavailable] {schema:aiterm.agent-resume-unavailable.v1,code:AGENT_RESUME_UNAVAILABLE,session_id,outcome:unavailable,effect:not_started,input:not_sent}. This effect is only the requested resume, never old business effects. There is no edge from this refusal to fresh launch.

Eligible recipe (a retained Antigravity machine conversation requires the machine harness) -> existing config validation -> existing resumeAgentInLock -> existing same-vendor conversation/new native launch/readiness -> ordinary aiterm.agent-launch-result.v1 startup.ready + initial_prompt.not_requested. Existing UNCONFIRMED/FAILED after actual resume admission retain uncertainty and are not converted to not_started. 0.70.80 (a469e, BugHub d23c7c27): a resumed Claude or Codex that is already working (a Claude SessionStart hook answered a pending decision and started a turn; a Codex native queue) is a resume that worked: the readiness wait accepts the busy pane when the native harness is alive and busy (Codex: and has a running turn), the attempt is `ready`, no body is sent, the turn is not interrupted, and the result is the ordinary one with `startup: {status:"ready", reason:"turn_running"}` (`composer_ready` when the composer is idle). A fast recipe (0.70.81, a469f): fast is restored only by typing `/fast` into an idle composer, and typing into a running turn would steer it; so when the resume was accepted with a turn running, the fast restore is skipped, the seat stays at standard speed (`fast: false`), the saved recipe keeps `fast: true`, and the launch result carries `fast_error` `FAST_MODE_UNCONFIRMED` ("the turn was running at resume; fast was not restored"). The caller sets fast again when the seat is idle (agent_configure). An idle-composer resume restores fast as before. No summary/input is sent by this native flag. Parent callback and once-summary are execution ownership.

0.63.14 timing: caller timeout (if present) -> unchanged explicit readiness budget; otherwise current metadata.kind=codex ->50s, other kinds ->30s -> existing prepareAgentInput or completeFailedCodexResume -> unchanged stable samples/deadline/native proof -> ready or existing failed/inspect-session result. A partial draw no longer requires the launch-echo predicate to obtain the50s Codex resume budget. Fresh launch and subsequent ordinary dispatch retain their existing30s defaults. Current native/recipe/failed-resolution ownership and the source of every recovery decision remain unchanged.

The flag skips opportunistic idle-clock maintenance in the tool handler so a refused request does not first mutate another seat. No new store, provider fallback, historical lookup, process-survival gate or production action. Focused case: MCP missing/invalid/unsupported target cannot create a fresh native session; metadata may disappear before the call; a valid saved recipe follows existing guarded branch. Source and docs ship together.

Wire compatibility: error structuredContent is validated as success by SDK1.29 Client.callTool. The new unavailable envelope is therefore in typed _meta[aiterm/resume_unavailable], without structuredContent; success outputSchema remains unchanged. Caller retains this typed field.

Remote boundary: this new flag is local-only; remote requests are rejected before connection because an older remote server could strip the unknown optional flag and launch fresh. No capability negotiation or remote fallback is added.


## 0.63.9: saved working conversation after native loss

Function change: only require_existing_resume admission may prepare a saved working target with no lifecycle. Under the same send lock, require matching harness, captured vendor UUID, no resume attempt, and a known native snapshot with the requested name absent. refreshAgentResumeRecipe must produce a complete recipe and confirmedAgentResumeRecipe must accept it. Antigravity machine requires a retained machine recipe and uses ACP session/list then session/load for the same vendor ID. Codex uses existing captureCodexRecoveryProof, which pins the inherited conversation without requiring old task completion; no input is replayed. Unknown native absence, live target, missing vendor/config or mismatches refuse unchanged.

DFD: saved metadata/confirmed template -> fresh recipe -> existing Codex cold proof -> candidate hibernated lifecycle -> existing recipe/config checks -> metadata/native absence recheck -> same lifecycle file -> existing resumeAgentInLock -> normal readiness/new-launch receipt. Ordinary flag-absent launch and idle-timeout stop/write path stay unchanged.

Lifecycle representation: add an explicit origin:restart variant of the existing v1 hibernated record with the same launch/socket/recipe/proof/at/anchor fields, without old pane/native identity. It asserts verified absence and resumable configuration, not a successful idle stop or a surviving old worker. Do not fabricate PID/argv/native fields for a disappeared process. Existing idle record schema remains unchanged and strict. This is an additive record variant in the same native-owned store, no migration/new store. Older0.63.8 cannot read this new variant; do not roll it back mid-resume as a recovery action.

One focused native fixture case: working Codex without lifecycle/recipe, native killed retaining metadata -> missing vendor refused -> valid saved UUID/recipe resumes same conversation with a new launch; existing idle-hibernated path still resumes. No live vendor/auth/production targets or old test sweep.

The resume-only caller retains the existing queue/file lock and launch identity recheck, but passes the existing pinResume=false option: a disappeared old native must not be pinned before the locked absence/recipe decision. The resumed native is still created and verified by the existing resume path, including withAgentResumeTarget after readiness. Ordinary callers retain pinResume=true.

Preparation retains assertExecutionResumeSupported before refreshing recipe/proof and the existing withExecutionPreparation gate when committing lifecycle. Config mismatch still refuses before lifecycle commit or native creation.


## 0.63.10: launch-bound identity and retained default effort

Function map: require-existing preparation first proves native absence, then the existing strict Codex root resolver supplies a unique non-fork/newline-complete/cwd-matching launch-marked rollout and its current turn_context. Existing bindCodexTranscriptSession binds its UUID; the native owner retains the proven model and explicit effort or an explicit vendor_default origin for null effort. Missing/mixed/partial evidence refuses. Claude and ordinary launch are unchanged.

DFD: saved working metadata -> locked absent-native admission -> strict retained root + same-turn configuration -> UUID binding/model + confirmed template with optional reasoning_effort_source:vendor_default -> existing recipe/cold proof -> final metadata/native recheck -> existing resume. vendor_default is accepted only for Codex with null effort; absence of the marker remains incomplete configuration. Resume supplies the retained model and omits an effort override, under existing keepingCodexDefaults so normal configuration defaults are preserved. No guessed effective effort or fresh fallback. Pinned effort and idle-hibernation retain their existing paths.

One changed-contact case covers killed unbound working/default effort -> same UUID resume, missing/mixed/incomplete root rejection, unchanged pinned/idle path and canonical input preservation. The original failed lab request is not retried or reclassified.

Retained-root configuration reads use the existing16MiB transcript increment bound; larger or changing roots refuse rather than allocating unbounded data. Explicit later configuration clears the vendor-default marker. The existing readiness/template and recipe outputs retain that marker across generation changes.


The effort is taken as Codex wrote it in the same turn's `turn_context`: no key (Codex 0.180.0 writes none when the effort is left at the default) means the vendor default, like `null`, and any non-empty name passes (the list of names protected nothing; the name goes back to the same Codex, shell-quoted).

### Default effort: functions

```mermaid
flowchart LR
  P[prepareWorkingAgentResume] --> C[codexWorkingResumeConfiguration]
  S[recordStartedSettings] --> C
  C --> R[codexNativeRootRecord]
  P --> T[writeAgentResumeTemplate]
```

### Default effort: data flow

```mermaid
flowchart LR
  L[launch-bound rollout] --> X[turn_context of the last turn]
  X -->|model, effort or none| T[resume template]
  T -->|effort null = vendor_default| A[codex resume without an effort override]
```

### Default effort: states

```mermaid
stateDiagram-v2
  [*] --> Named: turn_context has an effort name
  [*] --> VendorDefault: no effort key, or null
  [*] --> Refused: no model, another cwd, an unreadable record
  Named --> Resumable
  VendorDefault --> Resumable
```

## Ordinary input after native loss (2026-11-08 incident)

A container restart can empty the tmux server while `<session>.<launch>.agent.json` and `.resume-native.json` survive with no lifecycle. Before this change the ordinary send pinned the saved native proof first, so `verifyCreatedNative` refused with `AGENT_RESUME_UNCONFIRMED` and every later send repeated it: the seat stayed unreachable while observe reported exists=false. Codex seats that were already idle-hibernated were unaffected.

Function change (`core.withAgentSendLock`, pinResume=true callers only): after the existing failed-Codex branch, when the current generation has no lifecycle, no own attempt, any previous attempt is ready/resolved, and the native list is known with the name absent, the caller does not pin the vanished native. It runs the same `prepareWorkingAgentResume` + `commitWorkingAgentResume` as require_existing_resume, which writes the existing origin:restart hibernated record under the same lock and recheck, then continues the same request. sendAgentMessage/dispatchAgentTurn then cold-resume through the unchanged `resumeAgentInLock` and deliver the body to the resumed native. Other locked callers see an ordinary hibernated seat.

Not resumable (harness other than Claude/Codex or Antigravity machine, missing vendor ID, incomplete recipe, missing Codex proof, configuration mismatch): `AGENT_SESSION_REQUIRED`, input not_sent, no lifecycle written. Saved records are left unchanged; a fresh agent_launch with the same name creates a new generation. Unknown native list or live native keeps the existing pin and refusals. An execution scope that does not support resume keeps `EXECUTION_UNSUPPORTED`.

DFD: send -> send lock -> metadata (no lifecycle) -> native list known/absent -> saved template/recipe/proof -> origin:restart lifecycle (same file/writer) -> resumeAgentInLock -> new native/launch (Antigravity machine loads the original vendor ID) -> body once. Failure before the lifecycle write -> AGENT_SESSION_REQUIRED/not_sent.

Focused case: `test/agent-idle-core.test.mjs` "ordinary send cold-resumes a seat whose native vanished…" (killed native with retained resume-native proof -> same vendor conversation, body delivered once; lost vendor conversation -> AGENT_SESSION_REQUIRED, then a fresh same-name launch).
