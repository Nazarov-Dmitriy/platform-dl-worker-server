const { mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");

const REPORT_TXT = "failure.txt";
const REPORT_LOG = "failure.log";
const REPORT_META = "failure-meta.txt";

function validateReportsDirectory(value, platform = process.platform) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (raw.includes("\0") || raw.includes("..") || raw.length > 4096)
    throw Error("Укажите обычную папку отчётов без перехода на уровень выше.");
  if (platform === "win32") {
    if (!/^[A-Za-z]:[\\/]/.test(raw))
      throw Error("Укажите абсолютную папку Windows для отчётов, например H:\\my project\\LRIGHT\\front\\system\\ci-reports.");
    if (/[<>"|?*]/.test(raw.slice(2)))
      throw Error("В пути папки отчётов есть недопустимые символы.");
    return raw.replace(/\//g, "\\").replace(/\\+$/, "");
  }
  if (!raw.startsWith("/") || raw.endsWith("/") || raw.includes("//"))
    throw Error("Укажите абсолютную папку Linux для отчётов, без завершающего слэша.");
  return raw;
}

function parseExtractOutput(output) {
  const text = String(output || "");
  const result = text.match(/^result:(\w+)/m)?.[1] || "";
  const job = text.match(/^job:(.*)$/m)?.[1]?.trim() || "";
  const idx = text.indexOf("\n---\n");
  const body = idx >= 0 ? text.slice(idx + 5).trim() : "";
  return { result, job, body };
}

function applyJobReport(target, { result, body, job, repository, at, io = { mkdirSync, writeFileSync, rmSync } } = {}) {
  const dir = String(target || "").trim();
  if (!dir) return { action: "skipped" };
  io.mkdirSync(dir, { recursive: true });
  const txt = join(dir, REPORT_TXT);
  const log = join(dir, REPORT_LOG);
  const meta = join(dir, REPORT_META);
  if (result === "Succeeded" || result === "Canceled" || result === "Cancelled") {
    io.rmSync(txt, { force: true });
    io.rmSync(log, { force: true });
    io.rmSync(meta, { force: true });
    return { action: "cleared" };
  }
  if (result !== "Failed") return { action: "skipped" };
  const text = String(body || "").trim() || "Не удалось найти причину в checkstyle/surefire/junit. Откройте GitHub Actions.";
  io.writeFileSync(txt, text.endsWith("\n") ? text : text + "\n", { encoding: "utf8" });
  io.rmSync(log, { force: true });
  io.writeFileSync(meta, [
    "repository: " + String(repository || ""),
    "job: " + String(job || ""),
    "result: Failed",
    "written: " + String(at || new Date().toISOString()),
  ].join("\n") + "\n", { encoding: "utf8" });
  return { action: "written" };
}

module.exports = { REPORT_TXT, REPORT_LOG, REPORT_META, validateReportsDirectory, parseExtractOutput, applyJobReport };
