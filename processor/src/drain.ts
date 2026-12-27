export type DrainSnapshot = {
  draining: boolean;
  closing: boolean;
  running: number;
  attempts: number;
  outbox: number;
  pendingCommands: number;
  fetching: boolean;
};

export function drainHold(s: DrainSnapshot): string {
  if (!s.draining || s.closing) return "";
  if (s.running > 0) return "jobs";
  if (s.attempts > 0) return "attempts";
  if (s.outbox > 0) return "outbox";
  if (s.pendingCommands > 0) return "commands";
  if (s.fetching) return "model";
  return "";
}

export function isDrainReady(s: DrainSnapshot): boolean {
  return s.draining && !s.closing && drainHold(s) === "";
}
