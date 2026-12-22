import { AitermError } from "../errors.js";
import { sleep, type AgentMetadata } from "../agent-shared.js";
import type { AgentModelUi } from "../agent-model-ui.js";
import { resolveAgentBin } from "../agent-resolver.js";
import type { AgentModelCatalog } from "../model-catalog.js";
import { claudeModelPicker, claudeModelPickerRow, claudePickerRowByName, claudeModelDisplayName, claudeModelSwitchConfirm,
  claudeModelSwitchResult, claudeModelSwitchResults, claudePaneObservation, claudeModelChoices, type ClaudeModelPicker } from "./claude.js";

const CLAUDE_MODEL_PICKER_TIMEOUT_MS = 8_000;
const CLAUDE_MODEL_PICKER_KEY_TIMEOUT_MS = 1_500;
const CLAUDE_MODEL_SWITCH_TIMEOUT_MS = 15_000;
const CLAUDE_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];

export async function configureClaudeForSessionOnly(
  name: string,
  meta: AgentMetadata,
  model: string | null,
  effort: string | null,
  beforeChange: () => void,
  ui: AgentModelUi & { ready(): Promise<{ ready: boolean }> },
  catalogEnv: NodeJS.ProcessEnv = process.env, // the seat's own root and login (model-configuration.md)
  // The seat's turn is running: `/model` would only queue as a user message, so the picker opens with Alt+P, and no Esc or
  // ready wait is used outside the picker (an Esc in a running turn stops it; the turn goes on after the switch).
  inTurn = false,
): Promise<void> {
  let selectionIssued = false;
  const screen = () => ui.screen();
  const until = async <T>(read: () => T | null | undefined, timeoutMs: number): Promise<T | null> => {
    const deadline = performance.now() + timeoutMs;
    do {
      const got = read();
      if (got) return got;
      await sleep(100);
    } while (performance.now() < deadline);
    return null;
  };
  // Escは、選ぶ画面か確かめの画面が出ている間だけ打つ（入力欄へ戻った後のEscは、ほかの操作を取り消してしまう）。
  // 設定を決めるのはsと確かめのEnterだけ。sの前に断り、閉じた画面を読めた時だけ、設定は選ばれていないと記録できる。
  const refuse = async (code: string, reason: string, relaunch = false): Promise<never> => {
    const closed = () => { const now = screen(); return !claudeModelPicker(now) && !claudeModelSwitchConfirm(now); };
    let shut = closed();
    for (let i = 0; i < 3 && !shut; i++) {
      ui.key("Escape");
      await sleep(300);
      shut = closed();
    }
    const error = new AitermError(`${code} vendor=claude session=${name}\n${reason}. ` +
      (selectionIssued ? "The settings may have changed. Do not resend." : "model and reasoning_effort were not changed."), 2);
    error.configureRefusal = { code, relaunch, selection_excluded: !selectionIssued && shut };
    throw error;
  };
  const picker = (): ClaudeModelPicker | null => claudeModelPicker(screen());
  const cursorOf = (p: ClaudeModelPicker | null) => p?.rows.find((row) => row.cursor) ?? null;
  // 1回押して、画面の今の行かeffortが変わるまで待つ。変わらなければnull（端で止まった・キーが落ちた）。
  // キーが落ちる事があるので、変わらなければ1度だけ押し直す。
  const press = async (key: string, changed: (p: ClaudeModelPicker) => boolean): Promise<ClaudeModelPicker | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      ui.key(key);
      const next = await until(() => { const p = picker(); return p && changed(p) ? p : null; }, CLAUDE_MODEL_PICKER_KEY_TIMEOUT_MS);
      if (next) return next;
    }
    return null;
  };

  const resultsBefore = inTurn ? claudeModelSwitchResults(screen()) : [];
  if (inTurn) ui.key("M-p"); else await ui.command("/model");
  let now = await until(picker, CLAUDE_MODEL_PICKER_TIMEOUT_MS);
  if (!now) {
    // 読めない形の画面が開いたままだと、席が次の文を受け取れない。入力待ちでも動作中でもない時だけ、Escを1度打って閉じる。
    let state = claudePaneObservation(screen());
    // In a running turn the picker may be open but not readable; Esc closes it only while its heading is on screen
    // (anywhere else an Esc stops the turn), and a picker left open would take the next typed message as keys (Z43).
    const headingShown = () => /^\s*(?:Select model|Choose a model)\s*$/mu.test(screen());
    let closedPicker = false;
    if (inTurn) {
      for (let i = 0; i < 3 && headingShown(); i++) { ui.key("Escape"); await sleep(300); }
      closedPicker = !headingShown();
    }
    if (!inTurn && state.state === "unknown") {
      ui.key("Escape");
      await sleep(500);
      state = claudePaneObservation(screen());
    }
    const error = new AitermError(
      `CLAUDE_MODEL_PICKER_NOT_SHOWN vendor=claude session=${name} state=${state.state}/${state.reason}\n` +
        "Cannot read the Claude Code /model picker screen (the screen layout likely changed with the Claude Code version). model and reasoning_effort were not changed.",
      2,
    );
    // 読めない画面が何を受けたかは分からないので、選ばれていないとは記録しない。
    // In a running turn only the opening key and the closing Esc were sent, so nothing was selected once the picker is gone.
    error.configureRefusal = { code: "CLAUDE_MODEL_PICKER_NOT_SHOWN", relaunch: false, selection_excluded: closedPicker };
    throw error;
  }
  if (!now.session_only) {
    return refuse(
      "CLAUDE_MODEL_SESSION_ONLY_UNAVAILABLE",
      "This Claude Code /model picker screen has no way to choose for this conversation only (s to use this session only). " +
        "The choice that rewrites the terminal default is not used",
      true,
    );
  }

  let targetIndex: number | null = null;
  if (model) {
    // 見えていない行は、下へ送りながら集める（一周するか、端で止まるまで）。
    const known = new Map(now.rows.map((row) => [row.index, row]));
    const start = cursorOf(now);
    if (!start) return refuse("CLAUDE_MODEL_PICKER_UNREADABLE", "Cannot read the current row of the picker screen");
    let at = start.index;
    const seen = new Set([at]);
    for (let i = 0; i < 80; i++) {
      const before = at;
      const next = await press("Down", (p) => { const c = cursorOf(p); return !!c && c.index !== before; });
      if (!next) break;
      now = next;
      for (const row of next.rows) known.set(row.index, row);
      at = cursorOf(next)!.index;
      if (seen.has(at)) break;
      seen.add(at);
    }
    const rows = [...known.values()].sort((a, b) => a.index - b.index);
    let target = claudeModelPickerRow(rows, model);
    let offered = false; // native catalogにある（起こし直せば使える見込み）
    const alias = /^[a-z]+$/iu.test(model) && model.toLowerCase() !== "default";
    if (!target || alias) {
      const bin = meta.agent_executable ?? resolveAgentBin("claude");
      if (!bin) return refuse("CLAUDE_MODEL_CATALOG_UNAVAILABLE", "Claude Code CLI not found");
      let catalog: AgentModelCatalog;
      try { catalog = await claudeModelChoices(bin, meta.cwd ?? process.cwd(), catalogEnv); }
      catch (error) { return refuse("CLAUDE_MODEL_CATALOG_UNAVAILABLE", error instanceof Error ? error.message : String(error)); }
      const native = catalog.models.find(item => item.id.toLowerCase() === model.toLowerCase());
      const label = native?.display_name ?? native?.id ?? model;
      const shown = claudeModelDisplayName(model);
      offered = !!native || catalog.models.some(item => item.display_name?.toLowerCase() === shown);
      // An alias the CLI resolves to a named version means that version, even an older one; an alias it names without a
      // version (`Fable`, both picker layouts; Kiro 2026-11-14) or not at all keeps the family's newest row.
      if (!target || (alias && /\d/u.test(label))) target = claudePickerRowByName(rows, label);
    }
    if (!target) {
      const names = rows.map((row) => row.resolved && row.resolved !== row.label && !/^default\b/iu.test(row.label)
        ? `${row.label} (${row.resolved})` : row.label).join(", ");
      return refuse("CLAUDE_MODEL_NOT_IN_PICKER", `${model} is not on the Claude Code /model picker screen (available models: ${names})`, offered);
    }
    for (let i = 0; i < 80 && at !== target.index; i++) {
      const before = at;
      const next = await press(target.index > at ? "Down" : "Up", (p) => { const c = cursorOf(p); return !!c && c.index !== before; });
      if (!next) break;
      now = next;
      at = cursorOf(next)!.index;
    }
    if (at !== target.index) return refuse("CLAUDE_MODEL_PICKER_UNREADABLE", `Cannot move to the ${target.label} row on the picker screen`);
    // 起きた後にClaude Codeが更新された席では、「Update Claude Code to use this model」の行が出る。その行にはEnterもsも無い。
    if (!now.session_only) {
      return refuse(
        "CLAUDE_MODEL_NOT_SELECTABLE",
        `${target.label} cannot be selected in this seat's Claude Code (that row on the picker screen shows no key to select it; the seat's Claude Code is likely outdated)`,
        true,
      );
    }
    targetIndex = target.index;
  }

  if (effort) {
    const wanted = CLAUDE_EFFORT_ORDER.indexOf(effort);
    const row = cursorOf(now)?.label ?? model ?? "this model";
    // そのmodelに無い段は飛ばされて行き来になるので、回数で打ち切る。
    for (let i = 0; i < CLAUDE_EFFORT_ORDER.length + 3 && now.effort !== effort; i++) {
      const current: string | null = now.effort;
      const from = current === null ? -1 : CLAUDE_EFFORT_ORDER.indexOf(current);
      if (from < 0) return refuse("CLAUDE_EFFORT_NOT_SELECTABLE", `reasoning_effort cannot be selected for ${row}`);
      const next = await press(wanted > from ? "Right" : "Left", (p) => p.effort !== current);
      if (!next) break;
      now = next;
    }
    if (now.effort !== effort) return refuse("CLAUDE_EFFORT_NOT_SELECTABLE", `reasoning_effort=${effort} cannot be selected for ${row}`);
  }

  // 打つ直前に、もう1度読んで確かめる。
  const last = picker();
  const lastRow = cursorOf(last);
  if (!last || !lastRow || !last.session_only
    || (targetIndex !== null && lastRow.index !== targetIndex)
    || (effort && last.effort !== effort)) {
    return refuse("CLAUDE_MODEL_PICKER_UNREADABLE", "The screen just before selection does not match the selected row and effort");
  }
  beforeChange();
  selectionIssued = true;
  ui.key("s");

  let confirmed = false;
  const result = await until(() => {
    const text = screen();
    const confirm = claudeModelSwitchConfirm(text);
    if (confirm === "yes_selected" && !confirmed) {
      // 会話が今のmodelでcacheされている時の確かめ。1番（Yes, switch）が選ばれている時だけ進める。
      confirmed = true;
      ui.key("Enter");
      return null;
    }
    if (confirm || claudeModelPicker(text)) return null;
    if (!inTurn) return claudeModelSwitchResult(text);
    // In a running turn the result has no `❯ /model` line above it: take the newest result line that was not on screen before.
    const seen = (rows: { line: string }[], line: string) => rows.filter(row => row.line === line).length;
    const rows = claudeModelSwitchResults(text);
    return rows.filter(row => seen(rows, row.line) > seen(resultsBefore, row.line)).at(-1) ?? null;
  }, CLAUDE_MODEL_SWITCH_TIMEOUT_MS);
  if (!result) return refuse("CLAUDE_MODEL_SWITCH_UNCONFIRMED", "Cannot confirm Claude Code's switch notification");
  if (result.scope === "saved_as_default") {
    throw new AitermError(
      `CLAUDE_MODEL_SAVED_AS_DEFAULT vendor=claude session=${name}\n` +
        `Claude Code reported that it saved the selected value as the terminal default (${result.line}). Check ~/.claude/settings.json.`,
      2,
    );
  }
  if (result.scope !== "session_only") {
    throw new AitermError(
      `CLAUDE_MODEL_SWITCH_REFUSED vendor=claude session=${name}\n` +
        `Claude Code did not switch the model (${result.line}). model and reasoning_effort were not changed.`,
      2,
    );
  }
  if (inTurn) return; // the turn keeps running on the new model; there is no composer to wait for
  const ready = await ui.ready();
  if (!ready.ready) throw new AitermError("Cannot confirm completion of the Claude model change", 2);
}
