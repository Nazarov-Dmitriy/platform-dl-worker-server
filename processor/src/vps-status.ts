import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent } from "./agent.js";

export function vpsDrainRequested(stateDir: string) {
  return existsSync(join(stateDir, "drain"));
}

export function writeVpsStatus(agent: Agent) {
  const status = join(agent.config.stateDir, "vps-status");
  try {
    writeFileSync(status + ".pending", agent.vpsStatus() + "\n", { mode: 0o644 });
    renameSync(status + ".pending", status);
  } catch {
    // The host rejects a stale sample and will keep a draining VPS running.
  }
}
