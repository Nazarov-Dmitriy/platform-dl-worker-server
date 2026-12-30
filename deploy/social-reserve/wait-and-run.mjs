import { execve } from "node:process";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

const apiUrl = process.env.TELEGRAM_BOT_API_URL;
let ready = false;
for (let attempt = 0; attempt < 30 && !ready; attempt++) {
  try {
    const response = await fetch(apiUrl, { signal: AbortSignal.timeout(1000) });
    await response.body?.cancel();
    ready = response.status < 500;
  } catch {
    // The Local Bot API has not bound the port yet.
  }
  if (!ready) await setTimeout(1000);
}
if (!ready) throw new Error("LOCAL_TELEGRAM_BOT_API_UNAVAILABLE");
const botId = process.env.LOCAL_BOT_API_BOT_ID;
const token = readFileSync("/run/secrets/publishing-bot-token", "utf8").trim();
if (!/^[1-9][0-9]{0,15}$/.test(botId ?? "") || !/^[0-9]+:[A-Za-z0-9_-]+$/.test(token) || token.split(":")[0] !== botId) {
  throw new Error("RESERVE_BOT_OWNERSHIP_MISMATCH");
}
try {
  const response = await fetch(`${apiUrl}/bot${token}/getMe`, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json();
  if (!response.ok || !body.ok || !body.result?.is_bot || String(body.result.id) !== botId) {
    throw new Error("INVALID_BOT_IDENTITY");
  }
} catch {
  // Neither the URL nor Telegram's response belongs in the host journal.
  throw new Error("RESERVE_BOT_OWNERSHIP_UNVERIFIED");
}
execve(process.execPath, [process.execPath, "dist/main.js", "/etc/worker-config.json", "--reserve-social"], process.env);
