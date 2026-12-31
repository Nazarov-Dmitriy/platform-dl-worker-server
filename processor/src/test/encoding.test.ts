import test from "node:test";
import assert from "node:assert/strict";
import { detectHardwareEncoder, selectVideoEncoder, socialVideoCodecArgs, videoCodecArgs } from "../encoding.js";

test("video preference respects the requested profile and available encoder", () => {
  assert.equal(selectVideoEncoder("auto", "HARDWARE_ALLOWED", "h264_nvenc"), "h264_nvenc");
  assert.equal(
    selectVideoEncoder("auto", "HARDWARE_ALLOWED", "h264_videotoolbox"),
    "h264_videotoolbox",
  );
  assert.equal(selectVideoEncoder("auto", "HARDWARE_ALLOWED", undefined), "libx264");
  assert.equal(selectVideoEncoder("cpu", "HARDWARE_ALLOWED", "h264_nvenc"), "libx264");
  assert.equal(selectVideoEncoder("auto", "X264_EXACT", "h264_nvenc"), "libx264");
  assert.throws(() => selectVideoEncoder("gpu", "X264_EXACT", "h264_nvenc"), /PROFILE_REQUIRES_CPU/);
  assert.throws(() => selectVideoEncoder("gpu", "HARDWARE_ALLOWED", undefined), /GPU_UNAVAILABLE/);
});

test("hardware detection stays platform bound and never guesses", () => {
  // No encoder is advertised for platforms without a known hardware encoder.
  assert.equal(detectHardwareEncoder("ffmpeg", "linux"), undefined);
  // A missing binary cannot pass the trial encode.
  assert.equal(detectHardwareEncoder("definitely-not-ffmpeg", "darwin"), undefined);
  assert.equal(detectHardwareEncoder("definitely-not-ffmpeg", "win32"), undefined);
});

test("NVENC, VideoToolbox and CPU receive separate rate control options", () => {
  const cpu = videoCodecArgs("libx264", "slow", 25, 1200, 3);
  assert.equal(cpu[cpu.indexOf("-threads") + 1], "3");
  const gpu = videoCodecArgs("h264_nvenc", "slow", 25, 1200, 3);
  assert.ok(!gpu.includes("-crf"));
  assert.ok(gpu.includes("1200k"));
  assert.ok(gpu.includes("p5"));
  const mac = videoCodecArgs("h264_videotoolbox", "slow", 25, 1200, 3);
  assert.equal(mac[mac.indexOf("-c:v") + 1], "h264_videotoolbox");
  // Software fallback must stay forbidden, otherwise a Mac without a hardware
  // codec would silently encode on the CPU and misreport the mode.
  assert.equal(mac[mac.indexOf("-allow_sw") + 1], "0");
  assert.ok(!mac.includes("-crf"));
  assert.equal(mac[mac.indexOf("-b:v") + 1], "1200k");
  assert.equal(mac[mac.indexOf("-maxrate") + 1], "1800k");
  assert.equal(mac[mac.indexOf("-bufsize") + 1], "3600k");
});

test("social prepare uses the same encoder choice with a capped bitrate", () => {
  const cpu = socialVideoCodecArgs("libx264", 800, 4);
  assert.equal(cpu[cpu.indexOf("-c:v") + 1], "libx264");
  assert.equal(cpu[cpu.indexOf("-b:v") + 1], "800k");
  assert.equal(cpu[cpu.indexOf("-maxrate") + 1], "800k");
  const gpu = socialVideoCodecArgs("h264_nvenc", 2000, 4);
  assert.equal(gpu[gpu.indexOf("-c:v") + 1], "h264_nvenc");
  assert.equal(gpu[gpu.indexOf("-rc") + 1], "cbr");
  assert.equal(gpu[gpu.indexOf("-b:v") + 1], "2000k");
  assert.ok(!gpu.includes("libx264"));
  const mac = socialVideoCodecArgs("h264_videotoolbox", 1400, 4);
  assert.equal(mac[mac.indexOf("-c:v") + 1], "h264_videotoolbox");
  assert.equal(mac[mac.indexOf("-allow_sw") + 1], "0");
  assert.equal(mac[mac.indexOf("-b:v") + 1], "1400k");
});
