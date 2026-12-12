import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { macSigningArgs } from "./mac-signing.mjs";
const platform = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
if (!platform) throw new Error("Unsupported release platform: " + process.platform);
const cli = fileURLToPath(new URL("../node_modules/electron-builder/out/cli/cli.js", import.meta.url));
const args = process.argv.slice(2);
let signing;
try {
  signing = macSigningArgs({ platform: process.platform, env: process.env, argv: args });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const result = spawnSync(process.execPath, [cli, ...args, ...signing,
  "--config.directories.output=../releases/" + platform], {
  cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "inherit", windowsHide: true,
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
