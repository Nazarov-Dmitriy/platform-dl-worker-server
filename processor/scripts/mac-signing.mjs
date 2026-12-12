import { execFileSync } from "node:child_process";
import { join } from "node:path";

// macOS-сборка для личного использования не требует Apple Developer Program:
// ad-hoc подпись `-` даёт приложению валидную подпись, и оно запускается локально.
// Для локальной сборки отключаем hardened runtime, чтобы library validation
// пропускала фреймворки Electron. Нотарификация и метка времени требуют сертификата.
const IDENTITY_KEYS = ["--config.mac.identity", "-c.mac.identity"];
const APPLE_ID_CREDENTIALS = ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"];
const APPLE_API_CREDENTIALS = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"];

function setsIdentity(arg) {
  return IDENTITY_KEYS.some(key => arg === key || arg.startsWith(key + "="));
}

export function macSigningArgs({ platform, env = {}, argv = [] } = {}) {
  if (platform !== "darwin") return [];
  if (env.MAC_SIGN === "developer") {
    // Keep the same credential precedence as electron-builder.
    const required = APPLE_ID_CREDENTIALS.slice(0, 2).some(key => env[key])
      ? APPLE_ID_CREDENTIALS
      : APPLE_API_CREDENTIALS.some(key => env[key])
        ? APPLE_API_CREDENTIALS
        : ["APPLE_KEYCHAIN_PROFILE"];
    if (!required.every(key => env[key]?.trim())) {
      throw new Error(
        "MAC_SIGN=developer requires notarization credentials. Set one of: " +
        "APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID; " +
        "APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER; or APPLE_KEYCHAIN_PROFILE.",
      );
    }
    return [
      "--config.mac.type=distribution",
      "--config.mac.forceCodeSigning=true",
      "--config.mac.hardenedRuntime=true",
      "--config.mac.notarize=true",
      "--config.afterSign=./scripts/mac-signing.mjs",
    ];
  }
  if (argv.some(setsIdentity)) return [];
  if (env.CSC_LINK || env.CSC_NAME) return [];
  return [
    "--config.mac.identity=-",
    "--config.mac.hardenedRuntime=false",
    "--config.mac.timestamp=none",
    "--config.mac.notarize=false",
  ];
}

export function afterSign({ appOutDir, packager }, run = execFileSync) {
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`);
  const requirement = "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists";
  const options = { stdio: "inherit" };
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], options);
  run("/usr/bin/codesign", ["--verify", `-R=${requirement}`, app], options);
  run("/usr/bin/xcrun", ["stapler", "validate", app], options);
}
