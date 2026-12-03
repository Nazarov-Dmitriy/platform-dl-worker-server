const { availableParallelism } = require("node:os");
const { posix, win32 } = require("node:path");
function rebaseWorkPath(path, fromDir, toDir) {
  if (typeof path !== "string" || !fromDir || !toDir) return path;
  const paths = /^[A-Za-z]:|^\\\\/.test(fromDir) ? win32 : posix;
  if (!paths.isAbsolute(path)) return path;
  const relative = paths.relative(fromDir, path);
  if (relative === ".." || relative.startsWith(".." + paths.sep) || paths.isAbsolute(relative)) return path;
  return paths.join(toDir, relative);
}
function remapWorkDirModels(journal, fromDir, toDir) {
  if (!journal || fromDir === toDir) return journal;
  if (Array.isArray(journal.models))
    for (const model of journal.models)
      model.path = rebaseWorkPath(model.path, fromDir, toDir);
  return journal;
}
function validateModelTasks(input) {
  const raw = input?.modelTasks;
  if (raw == null) return ["speech"];
  if (!Array.isArray(raw) || raw.some((task) => task !== "speech" && task !== "subs" && task !== "generation"))
    throw Error("Выберите задачи этого компьютера.");
  return [...new Set(raw)];
}
function validateProcessing(input) {
  const maxParallel = Number(input.maxParallel ?? 1);
  const cpuThreads = Number(input.cpuThreads ?? Math.max(1, Math.floor(availableParallelism() / 2)));
  const videoMode = input.videoMode ?? "auto", audioMode = input.audioMode ?? "auto", generationMode = input.generationMode ?? "auto";
  if (!Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > 64)
    throw Error("Параллельных заданий должно быть от 1 до 64.");
  if (!Number.isInteger(cpuThreads) || cpuThreads < 1 || cpuThreads > availableParallelism())
    throw Error("Число CPU-потоков должно быть от 1 до " + availableParallelism() + ".");
  if (!["auto", "cpu", "gpu"].includes(videoMode) || !["auto", "cpu", "gpu"].includes(audioMode) || !["auto", "cpu", "gpu"].includes(generationMode))
    throw Error("Выберите режим обработки.");
  return { maxParallel, cpuThreads, videoMode, audioMode, generationMode };
}
module.exports = { validateProcessing, validateModelTasks, remapWorkDirModels, rebaseWorkPath };
