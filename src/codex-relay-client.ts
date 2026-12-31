import { createConnection } from "node:net";
import WebSocket from "ws";
import { CodexDeliveryError } from "./codex-delivery-error.js";
import { resolveRelaySocket } from "./codex-relay-config.js";
import { windowsSocketConnection } from "./windows-codex-connection.js";

export type RelayRequest = (method: string, params: unknown) => Promise<any>;

/** 公式受付へ追加接続する。Desktopへの承認要求や通知には応答しない。 */
export async function withCodexRelay<T>(socketPath: string, action: (request: RelayRequest) => Promise<T>, timeout = 15_000,
  options: { experimentalApi?: boolean } = {}): Promise<T> {
  let connection: { url: string; options: WebSocket.ClientOptions };
  try {
    if (process.platform === "win32") connection = windowsSocketConnection(socketPath);
    else {
      const socket = resolveRelaySocket(socketPath);
      connection = { url: "ws://localhost/rpc", options: { createConnection: () => createConnection(socket) } };
    }
  }
  catch (error) {
    if (error instanceof CodexDeliveryError) throw error;
    throw new CodexDeliveryError("CODEX_RELAY_UNAVAILABLE", "The official App Server socket does not exist. Restart Codex");
  }
  const socket = new WebSocket(connection.url, {
    ...connection.options, handshakeTimeout: timeout, perMessageDeflate: false,
  });
  let sequence = 0;
  let failure: string | null = null;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; writing: boolean }>();
  const fail = (message: string) => {
    failure = message;
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new CodexDeliveryError("CODEX_RELAY_TRANSPORT_FAILED", message, item.writing)); }
    pending.clear();
  };
  socket.on("error", () => fail("Communication with the official App Server failed"));
  socket.on("close", () => fail("The connection to the official App Server ended"));
  socket.on("message", (data, binary) => {
    let value: any;
    try { if (binary) throw new Error(); value = JSON.parse(data.toString()); }
    catch { fail("Cannot read the JSON response from the official App Server"); return; }
    if (value?.method !== undefined) return;
    const item = pending.get(value?.id);
    if (!item) return;
    clearTimeout(item.timer); pending.delete(value.id);
    if (value.error) item.reject(new CodexDeliveryError("CODEX_RECEIVER_REJECTED", typeof value.error.message === "string" ? value.error.message : "The official receiver rejected the request"));
    else if ("result" in value) item.resolve(value.result);
    else item.reject(new CodexDeliveryError("CODEX_RECEIVER_INVALID_RESPONSE", "The official receiver's response has no result", item.writing));
  });
  const request: RelayRequest = (method, params) => new Promise((resolve, reject) => {
    if (failure || socket.readyState !== WebSocket.OPEN) { reject(new CodexDeliveryError("CODEX_RELAY_UNAVAILABLE", failure ?? "The connection is not open")); return; }
    const id = ++sequence;
    const writing = method === "turn/start";
    // A loop blocked past the deadline fires this timer before reading an answer already received (Steer 0.5.3 does the same).
    const timer = setTimeout(() => setImmediate(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new CodexDeliveryError("CODEX_RECEIVER_TIMEOUT", `Cannot confirm the response to ${method}`, writing));
    }), timeout);
    pending.set(id, { resolve, reject, timer, writing });
    socket.send(JSON.stringify({ id, method, params }), error => { if (error) fail("Failed to send to the official App Server"); });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", () => reject(new CodexDeliveryError("CODEX_RELAY_UNAVAILABLE", "Cannot connect to the official App Server")));
      socket.once("close", () => reject(new CodexDeliveryError("CODEX_RELAY_UNAVAILABLE", "The official App Server closed the connection")));
    });
    await request("initialize", { clientInfo: { name: "aiterm_parent_delivery", version: "1" },
      ...(options.experimentalApi ? { capabilities: { experimentalApi: true } } : {}) });
    socket.send(JSON.stringify({ method: "initialized" }));
    return await action(request);
  } finally {
    for (const item of pending.values()) clearTimeout(item.timer);
    pending.clear();
    socket.terminate();
  }
}

export async function verifyLoadedParent(request: RelayRequest, threadId: string): Promise<void> {
  let cursor: string | null = null;
  do {
    const result = await request("thread/loaded/list", { limit: 100, ...(cursor ? { cursor } : {}) });
    if (!Array.isArray(result?.data)) throw new CodexDeliveryError("CODEX_RECEIVER_INVALID_RESPONSE", "Cannot confirm the list of running tasks");
    if (result.data.includes(threadId)) {
      const read = await request("thread/read", { threadId, includeTurns: false });
      if (read?.thread?.id !== threadId) throw new CodexDeliveryError("CODEX_PARENT_UNAVAILABLE", "Parent task identification does not match");
      const subagent = read.thread.source?.subAgent;
      if (subagent && typeof subagent === "object" && "thread_spawn" in subagent) {
        throw new CodexDeliveryError("CODEX_PARENT_UNSUPPORTED", "Codex native sub-agents do not accept direct input from external processes");
      }
      return;
    }
    const next = result.nextCursor ?? null;
    if (next !== null && (typeof next !== "string" || next === cursor)) throw new CodexDeliveryError("CODEX_RECEIVER_INVALID_RESPONSE", "Invalid task list continuation");
    cursor = next;
  } while (cursor);
  throw new CodexDeliveryError("CODEX_PARENT_UNAVAILABLE", "The parent task is not on the same official App Server. No resume in another process or fallback to a queue is performed");
}
