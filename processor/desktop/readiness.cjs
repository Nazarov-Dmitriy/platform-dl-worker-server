"use strict";
const { spawnSync, execFileSync } = require("node:child_process");
const { dirname, basename, join } = require("node:path");

// Returns true when the binary can actually be launched. A missing file is
// ENOENT; on Windows a missing DLL (e.g. CUDA runtime) starts the process but
// exits with a large status such as 0xC0000135, so that is also treated as
// unavailable. A normal exit code (0..255) means the binary loaded and ran.
function commandAvailable(bin, args) {
  const result = spawnSync(bin, args, {
    windowsHide: true,
    stdio: "ignore",
    timeout: 8000,
  });
  if (result.error) return result.error.code !== "ENOENT";
  if (result.status !== null && (result.status < 0 || result.status > 255))
    return false;
  return true;
}

// One real frame through the platform encoder. VideoToolbox silently falls back
// to software, so allow_sw=0 makes the check mean "hardware or nothing".
function hardwareEncoder(ffmpeg, platform = process.platform) {
  const encoder =
    platform === "darwin" ? "h264_videotoolbox"
      : platform === "win32" ? "h264_nvenc"
        : undefined;
  if (!encoder || !ffmpeg) return undefined;
  const result = spawnSync(
    ffmpeg,
    ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
      "color=size=640x360:rate=1", "-frames:v", "1", "-an", "-c:v", encoder,
      ...(encoder === "h264_videotoolbox" ? ["-allow_sw", "0"] : []),
      "-f", "null", "-"],
    { windowsHide: true, timeout: 20000, stdio: "ignore" },
  );
  return result.status === 0 ? encoder : undefined;
}

// A packaged or Homebrew ffmpeg often lives outside PATH, so the ffprobe that
// ships beside it must be resolved the same way.
function siblingFfprobe(ffmpeg) {
  if (!ffmpeg.includes("/") && !ffmpeg.includes("\\")) return "ffprobe";
  return join(dirname(ffmpeg), basename(ffmpeg).replace(/ffmpeg/, "ffprobe"));
}

function encoderLabel(encoder, platform = process.platform) {
  if (encoder === "h264_videotoolbox") return "VideoToolbox";
  if (encoder === "h264_nvenc") return "NVENC";
  return platform === "darwin" ? "Процессор (нет VideoToolbox)" : "Процессор";
}

// Detect the real GPU rather than guessing by brand. nvidia-smi ships with the
// NVIDIA driver, so its presence confirms a usable CUDA path. AMD and Intel
// have no ready Windows CUDA build in the whisper.cpp release, so they fall
// back to the universal CPU build. Apple Silicon always has a Metal device.
function detectGpu(platform = process.platform, arch = process.arch) {
  if (platform === "darwin") {
    if (arch !== "arm64") return { vendor: "unknown", cuda: false, metal: false, name: "" };
    let name = "Apple Silicon";
    try {
      const out = execFileSync("/usr/sbin/sysctl", ["-n", "machdep.cpu.brand_string"], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (out) name = out;
    } catch {}
    return { vendor: "apple", cuda: false, metal: true, name };
  }
  if (commandAvailable("nvidia-smi", ["-L"])) {
    let name = "NVIDIA";
    try {
      const out = execFileSync(
        "nvidia-smi",
        ["--query-gpu=name", "--format=csv,noheader"],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 5000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      const first = out.trim().split(/\r?\n/)[0];
      if (first) name = first;
    } catch {}
    return { vendor: "nvidia", cuda: true, metal: false, name };
  }
  let vendor = "unknown",
    name = "";
  if (platform === "win32")
    try {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-Command",
          "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join '|'"],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 8000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      name = out.trim();
      const lower = name.toLowerCase();
      if (lower.includes("nvidia")) vendor = "nvidia";
      else if (lower.includes("amd") || lower.includes("radeon")) vendor = "amd";
      else if (lower.includes("intel")) vendor = "intel";
    } catch {}
  return { vendor, cuda: false, metal: false, name };
}

function videoReadiness(ffmpeg = "ffmpeg") {
  const missing = [];
  if (!commandAvailable(ffmpeg, ["-version"])) missing.push("ffmpeg");
  if (!commandAvailable(siblingFfprobe(ffmpeg), ["-version"])) missing.push("ffprobe");
  const encoder = missing.length ? undefined : hardwareEncoder(ffmpeg);
  return { ok: missing.length === 0, missing, encoder, label: encoderLabel(encoder) };
}

function speechReadiness(whisperCpp) {
  const ok = commandAvailable(whisperCpp || "whisper-cli", ["--help"]);
  const accelerator =
    process.platform === "darwin" && process.arch === "arm64" ? "metal" : undefined;
  return { ok, missing: ok ? [] : ["whisper-cli"], accelerator };
}

module.exports = {
  videoReadiness,
  speechReadiness,
  commandAvailable,
  detectGpu,
  hardwareEncoder,
  encoderLabel,
  siblingFfprobe,
};
