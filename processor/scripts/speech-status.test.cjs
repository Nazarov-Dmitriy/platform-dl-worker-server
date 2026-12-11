const test = require("node:test");
const assert = require("node:assert/strict");
const {
  gpuAllowed,
  chipPhase,
  readyLine,
  errorLabels,
  jobStages,
} = require("../../panel/speech-status.js");

test("speech GPU is only offered for CUDA and Metal builds", () => {
  assert.equal(gpuAllowed(undefined), true);
  assert.equal(gpuAllowed("cuda"), true);
  assert.equal(gpuAllowed("metal"), true);
  assert.equal(gpuAllowed("cpu"), false);
});

test("speech chip stays off until both engine and model are ready", () => {
  assert.equal(chipPhase({ whisperOk: true, recognitionActive: true }), "idle");
  assert.equal(chipPhase({ whisperOk: false, recognitionActive: true }), "error");
  assert.equal(chipPhase({ whisperOk: true, recognitionActive: false }), "stopped");
  assert.equal(
    chipPhase({ whisperOk: true, recognitionActive: true, wanted: false }),
    "stopped",
  );
});

test("ready copy does not present a draft as a shipped speech feature", () => {
  assert.match(
    readyLine({ whisperOk: true, recognitionActive: false }),
    /нет активной модели/i,
  );
  assert.match(
    readyLine({ whisperOk: false, recognitionActive: false }),
    /не считается доступной/i,
  );
  assert.match(
    readyLine({ whisperOk: true, recognitionActive: true }),
    /не субтитры/i,
  );
});

test("transcribe failures have operator-facing labels and stages", () => {
  assert.equal(jobStages.TRANSCRIBING, "Распознавание речи");
  assert.equal(jobStages.ANALYZING, "Подготовка аудио");
  assert.match(errorLabels.UNSUPPORTED_LANGUAGE, /язык/i);
  assert.match(errorLabels.UNSUPPORTED_SOURCE, /аудиофайл/i);
});
