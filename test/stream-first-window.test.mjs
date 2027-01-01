// One line asked for (max_lines 1) reads a small window, not up to 8 MiB of the stream on the main thread.
import "./seat-env.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const { readStreamLines } = await import("../dist/claude-machine-stream.js");
const write = (first, rest) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sw-")), "stream.jsonl");
  fs.writeFileSync(file, first + "\n" + rest);
  return file;
};

test("one line of a large stream reads at most 64 KiB, and a longer first line still comes whole", t => {
  const sizes = [];
  const read = fs.readSync;
  t.mock.method(fs, "readSync", (fd, buffer, offset, length, position) => { sizes.push(length); return read(fd, buffer, offset, length, position); });
  syncBuiltinESMExports();
  const large = write("{}", ("x".repeat(1024) + "\n").repeat(9 * 1024));
  assert.deepEqual(readStreamLines(large, 0, fs.statSync(large).size, 1), { lines: ["{}"], offset: 3, more: true });
  assert.deepEqual(sizes, [64 * 1024]);
  const long = "y".repeat(200 * 1024);
  const file = write(long, "z\n");
  assert.deepEqual(readStreamLines(file, 0, fs.statSync(file).size, 1).lines, [long]);
});
