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

test("an explicit signing identity or certificate keeps the caller's signing configuration", async () => {
  const { macSigningArgs } = await import(moduleUrl);
  assert.deepEqual(macSigningArgs({ platform: "darwin", argv: ["--config.mac.identity=Developer ID Application: X"] }), []);
  assert.deepEqual(macSigningArgs({ platform: "darwin", env: { CSC_LINK: "cert.p12" } }), []);
  assert.deepEqual(macSigningArgs({ platform: "darwin", env: { CSC_NAME: "Developer ID Application: X" } }), []);
});

test("disabling certificate discovery still allows a local ad-hoc build", async () => {
  const { macSigningArgs } = await import(moduleUrl);
  const platform = "darwin";
  assert.deepEqual(
    macSigningArgs({ platform, env: { CSC_IDENTITY_AUTO_DISCOVERY: "false" } }),
    macSigningArgs({ platform }),
  );
});

test("developer builds reject missing or incomplete notarization credentials", async () => {
  const { macSigningArgs } = await import(moduleUrl);
  for (const env of [{}, { APPLE_ID: "test@example.com" }, { APPLE_API_KEY_ID: "test" }, { APPLE_KEYCHAIN_PROFILE: " " }]) {
    assert.throws(
      () => macSigningArgs({ platform: "darwin", env: { ...env, MAC_SIGN: "developer" } }),
      /requires notarization credentials/,
    );
  }
});

test("developer builds require signing and notarization with every supported credential type", async () => {
  const { macSigningArgs } = await import(moduleUrl);
  for (const credentials of [
    { APPLE_ID: "test@example.com", APPLE_APP_SPECIFIC_PASSWORD: "test", APPLE_TEAM_ID: "test" },
    { APPLE_API_KEY: "test.p8", APPLE_API_KEY_ID: "test", APPLE_API_ISSUER: "test" },
    { APPLE_KEYCHAIN_PROFILE: "test" },
  ]) {
    assert.deepEqual(macSigningArgs({
      platform: "darwin",
      env: { ...credentials, MAC_SIGN: "developer", CSC_LINK: "cert.p12" },
      argv: ["--config.mac.identity=test"],
    }), [
      "--config.mac.type=distribution",
      "--config.mac.forceCodeSigning=true",
      "--config.mac.hardenedRuntime=true",
      "--config.mac.notarize=true",
      "--config.afterSign=./scripts/mac-signing.mjs",
    ]);
  }
});

test("developer verification stops packaging if Developer ID or the attached ticket fails validation", async () => {
  const { afterSign } = await import(moduleUrl);
  const context = { appOutDir: "output", packager: { appInfo: { productFilename: "Worker Processor" } } };
  const app = join("output", "Worker Processor.app");
  const commands = [];
  afterSign(context, (command, args) => commands.push([command, args]));
  assert.deepEqual(commands, [
    ["/usr/bin/codesign", ["--verify", "--deep", "--strict", app]],
    ["/usr/bin/codesign", ["--verify", "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", app]],
    ["/usr/bin/xcrun", ["stapler", "validate", app]],
  ]);
  for (const failure of [1, 2, 3]) {
    let runs = 0;
    assert.throws(() => afterSign(context, () => {
      if (++runs === failure) throw new Error("verification failed");
    }), /verification failed/);
    assert.equal(runs, failure);
  }
});
