import { execFileSync, spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { InstalledModel } from "./journal.js";
import { listCues, parseVttDocument } from "./vtt.js";

export type Cue = { start: number; end: number; text: string; id?: string };
export type Transcript = { language: string; text: string; cues: Cue[] };

export function selectRecognition(
  models: InstalledModel[],
  mode: string,
  freeMemory: number,
): InstalledModel {
  const active = models.filter(
    (m) => m.state === "ACTIVE" && m.purpose === "RECOGNITION",
  );
  if (!active.length) throw new Error("MODEL_NOT_INSTALLED");
  const tests = active.filter((m) => m.executor === "catalog-test");
  if (tests.length) return tests[0];
  const ranked = active
    .filter((m) => freeMemory >= m.minimumRamBytes)
    .sort((a, b) => a.minimumRamBytes - b.minimumRamBytes);
  if (!ranked.length) throw new Error("INSUFFICIENT_MEMORY");
  if (mode === "FAST") return ranked[0];
  if (mode === "QUALITY") return ranked[ranked.length - 1];
  const fit = [...ranked]
    .reverse()
    .find((m) => freeMemory >= m.minimumRamBytes);
  return fit || ranked[0];
}

export function selectTranslation(
  models: InstalledModel[],
  source: string,
  target: string,
): InstalledModel | undefined {
  return models.find(
    (m) =>
      m.state === "ACTIVE" &&
      m.purpose === "TRANSLATION" &&
      m.translationDirections.some(
        (p) => p.source === source && p.target === target,
      ),
  );
}

// ISO 639 codes from Whisper/catalog → NLLB-200 Flores tags required by transformers.js.
const nllbFlores: Record<string, string> = {
  ar: "arb_Arab",
  az: "azj_Latn",
  be: "bel_Cyrl",
  cs: "ces_Latn",
  de: "deu_Latn",
  en: "eng_Latn",
  es: "spa_Latn",
  fr: "fra_Latn",
  hi: "hin_Deva",
  hy: "hye_Armn",
  it: "ita_Latn",
  ja: "jpn_Jpan",
  ka: "kat_Geor",
  kk: "kaz_Cyrl",
  ko: "kor_Hang",
  nl: "nld_Latn",
  pl: "pol_Latn",
  pt: "por_Latn",
  ru: "rus_Cyrl",
  tr: "tur_Latn",
  uk: "ukr_Cyrl",
  uz: "uzn_Latn",
  vi: "vie_Latn",
  zh: "zho_Hans",
};

export function nllbLanguage(code: string): string | undefined {
  const raw = String(code || "").trim();
  if (/^[a-z]{3}_[A-Za-z]{4}$/.test(raw)) return raw;
  return nllbFlores[raw.toLowerCase()];
}

export function transcribeContentTypeAllowed(raw: string): boolean {
  const ct = String(raw || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (ct.startsWith("audio/")) return true;
  return ["application/ogg", "video/webm", "video/mp4", "video/quicktime"].includes(
    ct,
  );
}

export function assertRecognitionLanguage(
  model: InstalledModel,
  requested: string,
) {
  if (!requested || requested === "auto") return;
  if (!model.recognitionLanguages.includes(requested))
    throw new Error("UNSUPPORTED_LANGUAGE");
}

export function parseWhisperProgress(log: string): number | undefined {
  const matches = [...log.matchAll(/progress\s*=\s*(\d{1,3})\s*%/gi)];
  if (!matches.length) return undefined;
  const n = Number(matches[matches.length - 1][1]);
  if (!Number.isFinite(n) || n < 0 || n > 100) return undefined;
  return n / 100;
}

export function gpuSpeechAvailable(status: number | null, log: string): boolean {
  return (
    status === 0 &&
    /whisper_backend_init_gpu: using [^\r\n]+ backend/.test(log) &&
    !/failed to initialize .* backend/.test(log)
  );
}

export function transcribeSource(
  source: string,
  model: InstalledModel,
  requested: string,
  whisperCpp?: string,
  mode: "auto" | "cpu" | "gpu" = "auto",
  cpuThreads = 2,
): Transcript {
  assertRecognitionLanguage(model, requested);
  if (model.executor === "catalog-test")
    return catalogTestSpeech(source, model.path, requested);
  if (model.executor === "whisper.cpp")
    return whisperCppSpeech(source, model.path, requested, whisperCpp, mode, cpuThreads);
  throw new Error("EXECUTOR_UNAVAILABLE");
}

export function transcribeSourceAsync(
  source: string,
  model: InstalledModel,
  requested: string,
  whisperCpp?: string,
  mode: "auto" | "cpu" | "gpu" = "auto",
  cpuThreads = 2,
  onProgress?: (progress: number) => void,
): Promise<Transcript> {
  assertRecognitionLanguage(model, requested);
  if (model.executor === "catalog-test")
    return Promise.resolve(catalogTestSpeech(source, model.path, requested));
  if (model.executor === "whisper.cpp")
    return whisperCppSpeechAsync(
      source,
      model.path,
      requested,
      whisperCpp,
      mode,
      cpuThreads,
      onProgress,
    );
  return Promise.reject(new Error("EXECUTOR_UNAVAILABLE"));
}

function catalogTestSpeech(
  source: string,
  packPath: string,
  requested: string,
): Transcript {
  const pack = JSON.parse(readFileSync(packPath, "utf8"));
  if (
    Number.isFinite(pack.delayMs) &&
    pack.delayMs > 0 &&
    pack.delayMs <= 60000
  )
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pack.delayMs);
  let body: any = {};
  try {
    body = JSON.parse(readFileSync(source, "utf8"));
  } catch {
    body = {};
  }
  const language =
    (requested !== "auto" && requested) ||
    body.language ||
    pack.language ||
    "en";
  const text = String(body.text || pack.text || "");
  const cues: Cue[] = Array.isArray(body.cues)
    ? body.cues
    : Array.isArray(pack.cues)
      ? pack.cues
      : [{ start: 0, end: 1, text }];
  if (!text) throw new Error("EMPTY_TRANSCRIPT");
  return { language, text, cues };
}

function whisperArgs(
  source: string,
  modelPath: string,
  requested: string,
  mode: "auto" | "cpu" | "gpu",
  cpuThreads: number,
  printProgress: boolean,
) {
  const args = [
    "-m",
    modelPath,
    "-f",
    source,
    "-oj",
    "-t",
    String(cpuThreads),
  ];
  if (printProgress) args.push("-pp");
  else args.push("-np");
  if (mode === "cpu") args.push("-ng");
  if (requested && requested !== "auto") args.push("-l", requested);
  else args.push("-l", "auto");
  return args;
}

function assertGpuSpeech(
  source: string,
  modelPath: string,
  exe: string,
  cpuThreads: number,
) {
  // -np hides the GPU-backend line this mode requires.
  const probe = spawnSync(
    exe,
    ["-m", modelPath, "-f", source, "-d", "1", "-nt", "-t", String(cpuThreads)],
    { timeout: 60000, windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
  );
  if (!gpuSpeechAvailable(probe.status, `${probe.stderr || ""}\n${probe.stdout || ""}`))
    throw Error("GPU_UNAVAILABLE");
}

function readWhisperOutput(source: string, requested: string): Transcript {
  const output = source + ".json";
  if (!existsSync(output)) throw new Error("EMPTY_TRANSCRIPT");
  return parseWhisperJson(JSON.parse(readFileSync(output, "utf8")), requested);
}

function whisperCppSpeech(
  source: string,
  modelPath: string,
  requested: string,
  bin?: string,
  mode: "auto" | "cpu" | "gpu" = "auto",
  cpuThreads = 2,
): Transcript {
  const exe = bin || "whisper-cli";
  if (mode === "gpu") assertGpuSpeech(source, modelPath, exe, cpuThreads);
  execFileSync(exe, whisperArgs(source, modelPath, requested, mode, cpuThreads, false), {
    timeout: 3600000,
    windowsHide: true,
    stdio: "ignore",
  });
  return readWhisperOutput(source, requested);
}

function whisperCppSpeechAsync(
  source: string,
  modelPath: string,
  requested: string,
  bin: string | undefined,
  mode: "auto" | "cpu" | "gpu",
  cpuThreads: number,
  onProgress?: (progress: number) => void,
): Promise<Transcript> {
  const exe = bin || "whisper-cli";
  if (mode === "gpu") assertGpuSpeech(source, modelPath, exe, cpuThreads);
  return new Promise((resolve, reject) => {
    const child = spawn(
      exe,
      whisperArgs(source, modelPath, requested, mode, cpuThreads, true),
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let log = "";
    const onData = (buf: Buffer) => {
      log += buf.toString();
      const progress = parseWhisperProgress(log);
      if (progress !== undefined) onProgress?.(progress);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("TRANSCRIBE_FAILED"));
    }, 3600000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      if (status !== 0) {
        reject(new Error("TRANSCRIBE_FAILED"));
        return;
      }
      try {
        resolve(readWhisperOutput(source, requested));
      } catch (e) {
        reject(e);
      }
    });
  });
}

export function parseWhisperJson(raw: any, requested = "auto"): Transcript {
  const language =
    raw?.result?.language || (requested !== "auto" ? requested : "");
  if (!/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(language))
    throw new Error("LANGUAGE_DETECTION_FAILED");
  if (!Array.isArray(raw.transcription)) throw new Error("EMPTY_TRANSCRIPT");
  const cues: Cue[] = raw.transcription
    .map((s: any) => ({
      start: Number(s.offsets?.from) / 1000,
      end: Number(s.offsets?.to) / 1000,
      text: String(s.text || "").trim(),
    }))
    .filter((c: Cue) => c.text);
  if (!cues.length) throw new Error("EMPTY_TRANSCRIPT");
  if (
    cues.some(
      (c) =>
        !Number.isFinite(c.start) ||
        !Number.isFinite(c.end) ||
        c.start < 0 ||
        c.end < c.start,
    )
  )
    throw new Error("INVALID_TRANSCRIPT_TIMESTAMPS");
  return { language, cues, text: cues.map((c) => c.text).join(" ") };
}

export function parseVtt(raw: string): Cue[] {
  return listCues(parseVttDocument(raw)).map((c) => ({
    start: c.start,
    end: c.end,
    text: c.text,
    id: c.id || undefined,
  }));
}

export function formatStamp(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const f = ms % 1000;
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(f, 3)}`;
}

export function cuesToVtt(cues: Cue[]) {
  return (
    "WEBVTT\n\n" +
    cues
      .map(
        (c, i) =>
          `${i + 1}\n${formatStamp(c.start)} --> ${formatStamp(c.end)}\n${c.text}\n`,
      )
      .join("\n")
  );
}

export function translateCues(
  cues: Cue[],
  source: string,
  target: string,
  model: InstalledModel,
): Cue[] {
  if (source === target) return cues;
  if (model.executor === "catalog-test") {
    const pack = JSON.parse(readFileSync(model.path, "utf8"));
    if ((pack.failTargets || []).includes(target))
      throw Object.assign(new Error("TRANSLATION_UNAVAILABLE"), {
        code: "TRANSLATION_UNAVAILABLE",
      });
    const table = pack.map?.[target] || {};
    const mapped = cues.map((c) => ({
      ...c,
      text: table[c.text] || table[c.id || ""] || `[${target}] ${c.text}`,
    }));
    if (pack.dropCues) return mapped.slice(0, Math.max(0, mapped.length - 1));
    if (pack.reorderCues) return [...mapped].reverse();
    return mapped;
  }
  throw new Error("EXECUTOR_UNAVAILABLE");
}

export function writeUtf8(path: string, text: string) {
  writeFileSync(path, text, { encoding: "utf8" });
}

export function extractAudio(ffmpeg: string, source: string, dest: string, cpuThreads = 2) {
  execFileSync(
    ffmpeg,
    [
      "-y",
      "-protocol_whitelist",
      "file,pipe",
      "-threads", String(cpuThreads),
      "-filter_threads", "1",
      "-i",
      source,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      dest,
    ],
    { timeout: 3600000, windowsHide: true, stdio: "ignore" },
  );
  if (!existsSync(dest)) throw new Error("AUDIO_EXTRACT_FAILED");
}

export function wavPath(dir: string) {
  return join(dir, "audio.wav");
}
