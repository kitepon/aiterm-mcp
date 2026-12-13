import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import test from "node:test";
import assert from "node:assert/strict";
import { testPlan } from "../scripts/test.mjs";

const gate = "/x/testgate.mjs";
const env = { TESTGATE_BIN: gate, TESTGATE_LOG: "/keep/log", PATH: "p" };
const present = () => true;

test("既定はtestgateのorigin/main差分実行で、全件上限1700秒とouter envを保つ", () => {
  const before = JSON.stringify(env);
  const [plan, ...rest] = testPlan([], env, present, "node");
  assert.equal(rest.length, 0);
  assert.deepEqual(plan.args, [gate, "run", "--base", "origin/main", "--", "node", "scripts/run-seat-tests.mjs", "--test", "test/*.test.mjs"]);
  assert.equal(plan.env.TESTGATE_FULL_LIMIT_SEC, "1700");
  assert.equal(plan.env.TESTGATE_LOG, "/keep/log");
  assert.equal(JSON.stringify(env), before);
  assert.equal(testPlan([], { ...env, TESTGATE_BASE: "origin/dev", TESTGATE_FULL_LIMIT_SEC: "60" }, present, "node")[0].args[3], "origin/dev");
  assert.equal(testPlan([], { ...env, TESTGATE_FULL_LIMIT_SEC: "60" }, present, "node")[0].env.TESTGATE_FULL_LIMIT_SEC, "60");
});

test("--full、TESTGATE_FULL=1、testgate不在は全件の2段（bare directoryなし）", () => {
  for (const plans of [testPlan(["--full"], env, present, "node"), testPlan([], { ...env, TESTGATE_FULL: "1" }, present, "node"), testPlan([], env, () => false, "node")]) {
    assert.deepEqual(plans.map((plan) => plan.args), [
      ["scripts/run-seat-tests.mjs", "--test", "test/seat-env.test.mjs"],
      ["scripts/run-seat-tests.mjs", "--test", "scripts/verify-release-commit.test.mjs", "test/*.test.mjs"],
    ]);
    assert.equal(plans[0].env.TESTGATE_LOG, "/keep/log");
  }
});
