const test = require("node:test"),
  assert = require("node:assert/strict");
const { join } = require("node:path");
const { legacyLaunchAgent, LABEL } = require("../desktop/macos-login.cjs");

function darwin(overrides = {}) {
  const calls = [];
  const result = legacyLaunchAgent({
    platform: "darwin",
    home: "/Users/worker",
    uid: 501,
    exists: () => true,
    run: (...args) => {
      calls.push(args);
      if (overrides.loadFails) throw Error("not loaded");
      return "";
    },
  });
  return { result, calls };
}

test("legacy LaunchAgent is reported only on macOS", () => {
  assert.equal(legacyLaunchAgent({ platform: "win32", exists: () => true }).installed, false);
  const { result } = darwin();
  assert.deepEqual(result, {
    installed: true,
    loaded: true,
    label: LABEL,
    path: join("/Users/worker", "Library", "LaunchAgents", "com.worker.processor.plist"),
  });
});

test("installed but unloaded agent does not claim to be running", () => {
  const { result } = darwin({ loadFails: true });
  assert.equal(result.installed, true);
  assert.equal(result.loaded, false);
});

test("missing plist short-circuits the launchctl probe", () => {
  let probed = false;
  const result = legacyLaunchAgent({
    platform: "darwin",
    home: "/Users/worker",
    uid: 501,
    exists: () => false,
    run: () => {
      probed = true;
    },
  });
  assert.equal(result.installed, false);
  assert.equal(result.loaded, false);
  assert.equal(probed, false);
});

