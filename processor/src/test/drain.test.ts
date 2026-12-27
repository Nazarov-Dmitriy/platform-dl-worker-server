import test from "node:test";
import assert from "node:assert/strict";
import { drainHold, isDrainReady, type DrainSnapshot } from "../drain.js";

const idle: DrainSnapshot = {
  draining: true,
  closing: false,
  running: 0,
  attempts: 0,
  outbox: 0,
  pendingCommands: 0,
  fetching: false,
};

test("drain is ready without a live session when local work is idle", () => {
  assert.equal(drainHold(idle), "");
  assert.equal(isDrainReady(idle), true);
});

test("drain waits only for local jobs, outbox, commands or a model fetch", () => {
  assert.equal(isDrainReady({ ...idle, draining: false }), false);
  assert.equal(isDrainReady({ ...idle, closing: true }), false);
  assert.equal(drainHold({ ...idle, running: 1 }), "jobs");
  assert.equal(drainHold({ ...idle, attempts: 1 }), "attempts");
  assert.equal(drainHold({ ...idle, outbox: 2 }), "outbox");
  assert.equal(drainHold({ ...idle, pendingCommands: 1 }), "commands");
  assert.equal(drainHold({ ...idle, fetching: true }), "model");
  assert.equal(isDrainReady({ ...idle, outbox: 1 }), false);
});
