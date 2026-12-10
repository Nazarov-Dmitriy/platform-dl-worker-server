import { execFileSync } from "node:child_process";

// macOS-сборка для личного использования не требует Apple Developer Program:
// ad-hoc подпись `-` даёт приложению валидную подпись, и оно запускается локально.
// hardenedRuntime несовместим с ad-hoc (library validation отклоняет фреймворки
// Electron), поэтому его отключаем; нотарификация и метка времени без
// сертификата Apple невозможны.
const IDENTITY_KEYS = ["--config.mac.identity", "-c.mac.identity"];

function setsIdentity(arg) {
  return IDENTITY_KEYS.some(key => arg === key || arg.startsWith(key + "="));
}

export function macSigningArgs({ platform, env = {}, argv = [], hasDeveloperId = false } = {}) {
  if (platform !== "darwin") return [];
  if (argv.some(setsIdentity)) return [];
  if (env.CSC_LINK || env.CSC_NAME || env.CSC_IDENTITY_AUTO_DISCOVERY) return [];
  if (env.MAC_SIGN === "developer" || hasDeveloperId) return [];
  return [
    "--config.mac.identity=-",
    "--config.mac.hardenedRuntime=false",
    "--config.mac.timestamp=none",
    "--config.mac.notarize=false",
  ];
}

export function hasDeveloperIdIdentity() {
  try {
    const out = execFileSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    return out.includes("Developer ID Application");
  } catch {
    return false;
  }
}