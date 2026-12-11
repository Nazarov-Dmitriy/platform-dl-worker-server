import { readFileSync } from "node:fs";
export type Pair = { source: string; target: string };
export type ModelFile = {
  path: string;
  bytes: number;
  sha256: string;
  url: string;
};
export type ModelEntry = {
  files?: ModelFile[];
  description?: string;
  sizeTier?: "SMALL" | "MEDIUM" | "LARGE";
  memoryRequirementsVerified?: boolean;
  id: string;
  revision: string;
  executor: string;
  purpose: "RECOGNITION" | "TRANSLATION" | "GENERATION";
  os: string[];
  architectures: string[];
  accelerators: string[];
  recognitionLanguages: string[];
  translationDirections: Pair[];
  downloadBytes: number;
  minimumRamBytes: number;
  minimumVramBytes: number;
  sha256: string;
  downloadUrl: string;
  license: string;
  descriptionSource: string;
  // Which job types the entry serves. Absent on entries written before the
  // dispatcher described them.
  operations?: string[];
};

// Languages from the OpenAI Whisper multilingual tokenizer, not a site locale list.
// https://github.com/openai/whisper/blob/main/whisper/tokenizer.py
export const whisperLanguages = [
  "en",
  "zh",
  "de",
  "es",
  "ru",
  "ko",
  "fr",
  "ja",
  "pt",
  "tr",
  "pl",
  "ca",
  "nl",
  "ar",
  "sv",
  "it",
  "id",
  "hi",
  "fi",
  "vi",
  "he",
  "uk",
  "el",
  "ms",
  "cs",
  "ro",
  "da",
  "hu",
  "ta",
  "no",
  "th",
  "ur",
  "hr",
  "bg",
  "lt",
  "la",
  "mi",
  "ml",
  "cy",
  "sk",
  "te",
  "fa",
  "lv",
  "bn",
  "sr",
  "az",
  "sl",
  "kn",
  "et",
  "mk",
  "br",
  "eu",
  "is",
  "hy",
  "ne",
  "mn",
  "bs",
  "kk",
  "sq",
  "sw",
  "gl",
  "mr",
  "pa",
  "si",
  "km",
  "sn",
  "yo",
  "so",
  "af",
  "oc",
  "ka",
  "be",
  "tg",
  "sd",
  "gu",
  "am",
  "yi",
  "lo",
  "uz",
  "fo",
  "ht",
  "ps",
  "tk",
  "nn",
  "mt",
  "sa",
  "lb",
  "my",
  "bo",
  "tl",
  "mg",
  "as",
  "tt",
  "haw",
  "ln",
  "ha",
  "ba",
  "jw",
  "su",
  "yue",
];

const osAll = ["windows", "darwin", "linux"];
const arch = ["amd64", "arm64"];

const whisperCppHF = "5359861c739e955e79d9a303bcbc70fb988958b1";
const whisperWithoutYue = whisperLanguages.filter(
  (language) => language !== "yue",
);

function whisperCppModel(
  id: string,
  revision: string,
  file: string,
  sha256: string,
  downloadBytes: number,
  minimumRamBytes: number,
  recognitionLanguages: string[],
): ModelEntry {
  return {
    id,
    revision,
    executor: "whisper.cpp",
    purpose: "RECOGNITION",
    os: osAll,
    architectures: arch,
    accelerators: ["cpu", "cuda", "metal"],
    recognitionLanguages,
    translationDirections: [],
    downloadBytes,
    minimumRamBytes,
    minimumVramBytes: 0,
    sha256,
    downloadUrl: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${whisperCppHF}/${file}`,
    license: "MIT",
    descriptionSource:
      "https://github.com/openai/whisper/blob/main/whisper/tokenizer.py",
    operations: ["media.transcribe", "media.subtitles"],
  };
}

export const bundledCatalog: ModelEntry[] = [
  ...JSON.parse(readFileSync(new URL("./generation-catalog.json", import.meta.url), "utf8")) as ModelEntry[],
  whisperCppModel(
    "whisper-cpp-small",
    "ggml-small-hf-5359861",
    "ggml-small.bin",
    "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    487601967,
    2 * 1024 ** 3,
    whisperWithoutYue,
  ),
  whisperCppModel(
    "whisper-cpp-medium",
    "ggml-medium-hf-5359861",
    "ggml-medium.bin",
    "6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208",
    1533763059,
    5 * 1024 ** 3,
    whisperWithoutYue,
  ),
  whisperCppModel(
    "whisper-cpp-large-v3",
    "ggml-large-v3-hf-5359861",
    "ggml-large-v3.bin",
    "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2",
    3095033483,
    10 * 1024 ** 3,
    whisperLanguages,
  ),
  ...(JSON.parse(
    readFileSync(
      new URL("./translation-catalog.json", import.meta.url),
      "utf8",
    ),
  ) as ModelEntry[]),
];

export function lookupCatalog(
  extra: ModelEntry[],
  id: string,
  revision: string,
): ModelEntry | undefined {
  return [...extra, ...bundledCatalog].find(
    (m) => m.id === id && m.revision === revision,
  );
}

export function allowedModelURL(raw: string) {
  const url = new URL(raw);
  if (url.protocol === "https:") return true;
  return (
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  );
}
