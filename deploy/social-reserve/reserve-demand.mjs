import { readFileSync } from "node:fs";
import { request } from "node:https";
import { rootCertificates } from "node:tls";

const config = JSON.parse(readFileSync("/etc/worker-config.json", "utf8"));
const endpoint = new URL(config.url);
if (endpoint.protocol !== "wss:" || endpoint.username || endpoint.password) {
  throw new Error("RESERVE_REQUIRES_SECURE_DISPATCHER");
}
endpoint.protocol = "https:";
endpoint.pathname = "/api/v2/device/social-reserve";
endpoint.search = "";
endpoint.hash = "";

const demand = await new Promise((resolve, reject) => {
  const req = request(endpoint, {
    headers: { Authorization: `Bearer ${process.env.PROCESSOR_TOKEN}` },
    ...(config.tlsCaFile ? { ca: [...rootCertificates, readFileSync(config.tlsCaFile)] } : {}),
    signal: AbortSignal.timeout(10_000),
  }, (res) => {
    if (res.statusCode !== 200) {
      res.resume();
      reject(new Error(`RESERVE_DEMAND_HTTP_${res.statusCode}`));
      return;
    }
    let response = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      response += chunk;
      if (response.length > 4096) req.destroy(new Error("INVALID_RESERVE_DEMAND"));
    });
    res.on("error", reject);
    res.on("end", () => {
      try {
        resolve(JSON.parse(response));
      } catch {
        reject(new Error("INVALID_RESERVE_DEMAND"));
      }
    });
  });
  req.on("error", reject);
  req.end();
});

if (demand.botId !== process.env.LOCAL_BOT_API_BOT_ID || typeof demand.start !== "boolean") {
  throw new Error("RESERVE_BOT_OWNERSHIP_MISMATCH");
}

let pending = false;
try {
  const journal = JSON.parse(readFileSync("/worker-state/journal.json", "utf8"));
  pending = journal.attempts.length > 0 || journal.outbox.length > 0;
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
process.exitCode = demand.start || pending ? 0 : 3;
