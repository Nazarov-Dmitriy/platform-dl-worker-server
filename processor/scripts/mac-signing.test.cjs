const test = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");

const moduleUrl = pathToFileURL(join(__dirname, "mac-signing.mjs")).href;

test("macOS build without certificates is signed ad-hoc and not notarized", async () => {
  const { macSigningArgs } = await import(moduleUrl);
  assert.deepEqual(macSigningArgs({ platform: "darwin" }), [
    "--config.mac.identity=-",
    "--config.mac.hardenedRuntime=false",
    "--config.mac.timestamp=none",
    "--config.mac.notarize=false",
  ]);
});

test("other platforms keep the default release arguments", async () => {
  const { macSigningArgs } = await import(moduleUrl);
  assert.deepEqual(macSigningArgs({ platform: "win32" }), []);
  assert.deepEqual(macSigningArgs({ platform: "linux" }), []);
});

test("an explicit identity or Apple credentials disable the ad-hoc fallback", async () => {
  const { macSigningArgs } = await import(moduleUrl);
  assert.deepEqual(macSigningArgs({ platform: "darwin", argv: ["--config.mac.identity=Developer ID Application: X"] }), []);
  assert.deepEqual(macSigningArgs({ platform: "darwin", env: { CSC_LINK: "cert.p12" } }), []);
  assert.deepEqual(macSigningArgs({ platform: "darwin", env: { CSC_NAME: "Developer ID Application: X" } }), []);
  assert.deepEqual(macSigningArgs({ platform: "darwin", hasDeveloperId: true }), []);
  assert.deepEqual(macSigningArgs({ platform: "darwin", env: { MAC_SIGN: "developer" } }), []);
});