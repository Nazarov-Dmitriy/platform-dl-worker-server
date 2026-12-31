import { spawnSync } from "node:child_process";
export type Mode = "auto" | "cpu" | "gpu";
export type HardwareEncoder = "h264_nvenc" | "h264_videotoolbox";
const platformEncoders: Record<string, HardwareEncoder> = {
  win32: "h264_nvenc",
  darwin: "h264_videotoolbox",
};
// A real one-frame encode proves the encoder works end to end. Listing encoders
// or trusting the GPU vendor is not enough: NVENC needs a matching driver and
// VideoToolbox needs a hardware codec. allow_sw=0 forbids the software fallback
// VideoToolbox would otherwise take silently.
export function trialEncode(ffmpeg: string, encoder: string): boolean {
  const result = spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
    "color=size=640x360:rate=1", "-frames:v", "1", "-an", "-c:v", encoder,
    ...(encoder === "h264_videotoolbox" ? ["-allow_sw", "0"] : []),
    "-f", "null", "-"],
    { windowsHide: true, timeout: 20000, stdio: "ignore" });
  return result.status === 0;
}
export function detectHardwareEncoder(
  ffmpeg: string,
  platform = process.platform,
): HardwareEncoder | undefined {
  const encoder = platformEncoders[platform];
  return encoder && trialEncode(ffmpeg, encoder) ? encoder : undefined;
}
export function selectVideoEncoder(mode: Mode, policy: string, hardware?: string) {
  if (mode === "gpu" && policy !== "HARDWARE_ALLOWED") throw Error("PROFILE_REQUIRES_CPU");
  if (mode === "gpu" && !hardware) throw Error("GPU_UNAVAILABLE");
  return mode !== "cpu" && policy === "HARDWARE_ALLOWED" && hardware ? hardware : "libx264";
}
export function videoCodecArgs(encoder: string, preset: string, crf: number, bitrate: number, threads: number) {
  if (encoder === "h264_videotoolbox")
    return ["-c:v", encoder, "-allow_sw", "0", "-b:v", bitrate + "k", "-maxrate", Math.round(bitrate * 1.5) + "k", "-bufsize", (bitrate * 3) + "k"];
  return encoder === "h264_nvenc" ? ["-c:v", encoder, "-preset", "p5", "-rc", "vbr", "-cq", String(crf),
    "-b:v", bitrate + "k", "-maxrate", Math.round(bitrate * 1.5) + "k", "-bufsize", (bitrate * 3) + "k"] :
    ["-c:v", "libx264", "-preset", preset, "-crf", String(crf), "-threads", String(threads)];
}

/** Bitrate ladder for social mp4. Same videoMode as lesson transcode. */
export function socialVideoCodecArgs(encoder: string, videoKbps: number, threads: number) {
  const rate = videoKbps + "k";
  const buf = 2 * videoKbps + "k";
  if (encoder === "h264_videotoolbox")
    return ["-c:v", encoder, "-allow_sw", "0", "-b:v", rate, "-maxrate", rate, "-bufsize", buf];
  if (encoder === "h264_nvenc")
    return ["-c:v", encoder, "-preset", "p5", "-rc", "cbr", "-b:v", rate, "-maxrate", rate, "-bufsize", buf];
  return ["-c:v", "libx264", "-threads", String(threads), "-preset", "veryfast", "-b:v", rate, "-maxrate", rate, "-bufsize", buf];
}
