"use strict";
const { existsSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { homedir } = require("node:os");
const { join } = require("node:path");

// The terminal install of the processor registers a LaunchAgent. Running the
// desktop app next to it would start two processors on one profile, so the app
// reports the leftover agent instead of silently competing with it.
const LABEL = "com.worker.processor";

function legacyLaunchAgent({
  label = LABEL,
  home = homedir(),
  platform = process.platform,
  uid = typeof process.getuid === "function" ? process.getuid() : undefined,
  exists = existsSync,
  run = execFileSync,
} = {}) {
  if (platform !== "darwin") return { installed: false, loaded: false, label };
  const path = join(home, "Library", "LaunchAgents", label + ".plist");
  const installed = exists(path);
  let loaded = false;
  if (installed && uid !== undefined) {
    try {
      run("launchctl", ["print", "gui/" + uid + "/" + label], {
        stdio: "ignore",
        timeout: 5000,
      });
      loaded = true;
    } catch {}
  }
  return { installed, loaded, label, path };
}

module.exports = { legacyLaunchAgent, LABEL };