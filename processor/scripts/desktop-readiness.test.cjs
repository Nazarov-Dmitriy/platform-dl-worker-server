const test = require("node:test");
const assert = require("node:assert/strict");
const { join, dirname } = require("node:path");
const { videoReadiness, encoderLabel, siblingFfprobe } = require("../desktop/readiness.cjs");

test("ffprobe is resolved beside a Homebrew or packaged ffmpeg", () => {
  assert.equal(siblingFfprobe("ffmpeg"), "ffprobe");
  const ffmpeg = join("/opt/homebrew/bin", "ffmpeg");
  assert.equal(siblingFfprobe(ffmpeg), join("/opt/homebrew/bin", "ffprobe"));
  assert.equal(dirname(siblingFfprobe(ffmpeg)), dirname(ffmpeg));
});

test("missing interpreter reports both binaries and never claims an encoder", () => {
  const result = videoReadiness(join("/nonexistent", "ffmpeg"));
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["ffmpeg", "ffprobe"]);
  assert.equal(result.encoder, undefined);
});

test("encoder label explains a Mac without VideoToolbox", () => {
  assert.equal(encoderLabel("h264_videotoolbox"), "VideoToolbox");
  assert.equal(encoderLabel("h264_nvenc"), "NVENC");
  assert.equal(encoderLabel(undefined, "darwin"), "Процессор (нет VideoToolbox)");
  assert.equal(encoderLabel(undefined, "win32"), "Процессор");
});
