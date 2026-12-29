import os from "node:os";
import path from "node:path";

/** Where psmux registers its servers. A module of its own so that psmux-send-worker loads no tmux-runtime state (native-runtime.md). */
export function psmuxDataDir(): string {
  const override = process.env.PSMUX_DATA_DIR;
  if (override) {
    if (!path.isAbsolute(override)) throw new Error("PSMUX_DATA_DIR must be absolute");
    return override;
  }
  return path.join(process.env.USERPROFILE || os.homedir(), ".psmux");
}
