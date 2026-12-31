import os from "node:os";
import { realpathSync, statSync, statfsSync, readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import type { Config } from "./config.js";
import type { Journal } from "./journal.js";

export function parseNvidiaMemory(out: string): { name: string; totalBytes: number; usedBytes: number } | null {
  // Report one adapter consistently: nvidia-smi's first device, never sum GPUs.
  const line = out.trim().split(/\r?\n/)[0];
  if (!line) return null;
  const parts = line.split(",").map((part) => part.trim());
  const total = Number(parts[parts.length - 2]), used = Number(parts[parts.length - 1]);
  if (parts.length < 3 || !Number.isFinite(total) || !Number.isFinite(used) || total <= 0 || used < 0 || used > total) return null;
  return { name: parts.slice(0, -2).join(", "), totalBytes: Math.round(total * 1024 ** 2), usedBytes: Math.round(used * 1024 ** 2) };
}
function parseNvidiaSmi(): ReturnType<typeof parseNvidiaMemory> {
  try {
    const out = execFileSync(
      "nvidia-smi",
      [
        "--query-gpu=name,memory.total,memory.used",
        "--format=csv,noheader,nounits",
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return parseNvidiaMemory(out);
  } catch {
    return null;
  }
}

function detectGpuName(): string {
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join '|'",
        ],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 8000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      return out.trim();
    } catch {}
  }
  return "";
}
export const transcodeCapability = {
  code: "media.transcode",
  recognitionLanguages: [] as string[],
  translationDirections: [] as { source: string; target: string }[],
  autoDetect: false,
  formats: ["hls"],
  availability: "ONLINE",
  profilePolicies: ["X264_EXACT"],
};
export const testCapabilities = [transcodeCapability];
export function slotBudget(
  c: Config,
  freeMemory: number,
  usedMemory: number,
  cpu: number,
  disk: number,
  pressure: string,
  available: boolean,
  vramUsedPercent: number | null = null,
) {
  return !c.paused &&
    available &&
    pressure === "NORMAL" &&
    (vramUsedPercent === null || vramUsedPercent < (c.vramThresholdPercent ?? 80)) &&
    usedMemory < (c.memoryThresholdPercent ?? c.threshold) &&
    cpu < (c.cpuThresholdPercent ?? c.threshold)
    ? Math.min(
        c.maxParallel,
        c.localSettings ? (c.cpuThreads || c.maxParallel) : c.maxParallel,
        Math.max(
          0,
          Math.floor((freeMemory - c.reserveMemoryBytes) / c.taskMemoryBytes),
        ),
      )
    : 0;
}
export class Resources {
  previous = os.cpus();
  private gpuInfo: ReturnType<typeof parseNvidiaMemory> = null;
  private gpuCheckedAt = 0;
  private gpuName: string | undefined;
  constructor(
    readonly config: Config,
    readonly journal: Journal,
  ) {
    // Never create workDir: a missing external volume must not fall back to the system disk.
    if (!journal.state.workVolume) {
      const path = realpathSync(config.workDir),
        s = statSync(path);
      if (!s.isDirectory()) throw new Error("WORK_DIRECTORY_REQUIRED");
      journal.state.workVolume = { path, dev: s.dev, ino: s.ino };
      journal.save();
    }
  }
  sample() {
    const c = this.config,
      cpus = os.cpus();
    let idle = 0,
      total = 0;
    for (let i = 0; i < cpus.length; i++) {
      const before = this.previous[i]?.times;
      if (!before) continue;
      idle += cpus[i].times.idle - before.idle;
      for (const key of Object.keys(before) as (keyof typeof before)[])
        total += cpus[i].times[key] - before[key];
    }
    this.previous = cpus;
    const cpu =
      total > 0 ? Math.max(0, Math.min(100, 100 * (1 - idle / total))) : 100;
    let free = os.freemem(),
      pressure = "NORMAL";
    if (process.platform === "linux") {
      try {
        const info = readFileSync("/proc/meminfo", "utf8");
        const m = /MemAvailable:\s+(\d+)/.exec(info);
        if (m) free = Number(m[1]) * 1024;
      } catch {
        pressure = "WARNING";
      }
    }
    if (process.platform === "darwin") {
      try {
        const info = execFileSync("/usr/bin/memory_pressure", ["-Q"], {
          timeout: 1500,
          encoding: "utf8",
        });
        const m = /free percentage:\s*(\d+)%/i.exec(info);
        if (!m) pressure = "WARNING";
        else if (Number(m[1]) < 20) pressure = "CRITICAL";
      } catch {
        pressure = "WARNING";
      }
    }
    let disk = 100,
      freeDisk = 0,
      available = false;
    try {
      const path = realpathSync(c.workDir),
        s = statSync(path),
        expected = this.journal.state.workVolume!;
      if (
        path !== expected.path ||
        s.dev !== expected.dev ||
        s.ino !== expected.ino
      )
        throw new Error("VOLUME_CHANGED");
      const f = statfsSync(path);
      freeDisk = Math.max(0, f.bavail * f.bsize - c.reserveDiskBytes);
      disk = f.blocks > 0 ? 100 * (1 - f.bavail / f.blocks) : 100;
      available = true;
    } catch {}
    const memory = 100 * (1 - free / os.totalmem());
    if (Date.now() - this.gpuCheckedAt > 10000) {
      this.gpuInfo = parseNvidiaSmi();
      this.gpuCheckedAt = Date.now();
    }
    const gpuInfo = this.gpuInfo;
    if (this.gpuName === undefined) this.gpuName = process.platform === "darwin" && process.arch === "arm64" ? "Apple Silicon GPU" : detectGpuName();
    const gpuName = gpuInfo?.name || this.gpuName;
    return {
      memoryTotalBytes: os.totalmem(),
      deviceOS: process.platform === "win32" ? "windows" : process.platform,
      deviceArchitecture: process.arch === "x64" ? "amd64" : process.arch,
      accelerator: gpuInfo ? "cuda" : process.platform === "darwin" && process.arch === "arm64" ? "metal" : "unknown",
      cpuPercent: cpu,
      memoryUsedPercent: memory,
      memoryPressure: pressure,
      // Dispatcher admission rejects fill >= 80% even when tens of GB are free.
      // Offer already checks FreeDiskBytes against the job size.
      diskUsedPercent:
        available && freeDisk > 0
          ? Math.min(disk, (c.diskThresholdPercent ?? c.threshold) - 0.01)
          : disk,
      freeMemoryBytes: free,
      freeDiskBytes: freeDisk,
      freeVramBytes: gpuInfo ? gpuInfo.totalBytes - gpuInfo.usedBytes : null,
      vramTotalBytes: gpuInfo ? gpuInfo.totalBytes : null,
      vramUsedBytes: gpuInfo ? gpuInfo.usedBytes : null,
      gpuName: gpuName || null,
      encoderBusyPercent: null,
      availableSlots: slotBudget(
        {
          ...c,
          taskMemoryBytes: Math.max(
            c.taskMemoryBytes,
            ...this.journal.state.models
              .filter((m) => m.state === "ACTIVE")
              .map((m) => m.minimumRamBytes),
          ),
        },
        free,
        memory,
        cpu,
        disk,
        pressure,
        available,
        gpuInfo ? 100 * gpuInfo.usedBytes / gpuInfo.totalBytes : null,
      ),
      paused: c.paused,
      workDiskAvailable: available,
    };
  }
}
