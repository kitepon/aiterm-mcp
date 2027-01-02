import * as fs from "node:fs";

/** Reads a state machine (*.machine.json) and returns one transition lookup; undefined when the diagram has no such transition. */
export function loadMachine(file: URL): (state: string, event: string) => string | undefined {
  const { states } = JSON.parse(fs.readFileSync(file, "utf8")) as { states: Record<string, { on?: Record<string, { target: string }> }> };
  return (state, event) => states[state]?.on?.[event]?.target;
}
