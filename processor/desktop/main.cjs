delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  Tray,
  Menu,
  nativeImage,
  safeStorage,
} = require("electron");
const { fork, execFileSync, execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  createWriteStream,
  readdirSync,
  statSync,
  cpSync,
  rmSync,
  mkdtempSync,
} = require("node:fs");
const { join, delimiter } = require("node:path");
const { pathToFileURL } = require("node:url");
const { pipeline } = require("node:stream/promises");
const https = require("node:https");
const { validateProcessing, validateModelTasks, remapWorkDirModels } = require("./processing.cjs");
const generationEngine = require("./generation-engine.cjs");
const { availableParallelism, tmpdir } = require("node:os");
const { validateSettings } = require("./settings.cjs");
const { createLoginController, NAME } = require("./login.cjs");
const { legacyLaunchAgent } = require("./macos-login.cjs");
const homebrewBins = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];
const {
  videoReadiness,
  speechReadiness,
  commandAvailable,
  detectGpu,
  siblingFfprobe,
} = require("./readiness.cjs");
const { CiRunner, validateCiSettings } = require("./ci-runner.cjs");
const { inspectWslDisk, retargetWslDisk } = require("./ci-wsl.cjs");
const { createDiskMaintenance } = require("./ci-maintenance.cjs");
let ciRepos = [{ id: "worker-build", repository: "Nazarov-Dmitriy/dream-breasts-server", distribution: "Worker-CI", directory: "/home/worker/worker-ci-runner", name: "worker-build", enabled: true }];
const ciRunners = new Map();
const diskMaintenance = createDiskMaintenance();
let maintainingDisk = false;
async function withDiskMaintenance(callback) {
  if (maintainingDisk) throw Error("Дождитесь завершения обслуживания диска сборок.");
  maintainingDisk = true;
  try { return await callback(); } finally { maintainingDisk = false; }
}
function ciRunnerFor(id) {
  if (!ciRunners.has(id)) {
    const runner = new CiRunner({
      diskMaintenance,
      withMaintenance: (settings, callback) => withDiskMaintenance(() => {
        const peers = ciRepos.filter(entry => entry.id !== id && entry.distribution === settings.distribution);
        const pauseAll = peers.reduceRight((next, entry) => () => {
          const peer = ciRunnerFor(entry.id);
          return peer.exclusive(() => peer.pauseForMaintenance(entry, next));
        }, callback);
        return pauseAll();
      }),
    });
    runner.on("status", status => {
      if (window && !window.isDestroyed()) window.webContents.send("processor:ci-status", { key: id, status });
    });
    ciRunners.set(id, runner);
  }
  return ciRunners.get(id);
}
function validateCiRepos(input) {
  if (!Array.isArray(input) || input.length === 0) throw Error("Добавьте хотя бы один репозиторий.");
  const ids = new Set(), dirs = new Set(), names = new Set();
  return input.map((item, index) => {
    const entry = validateCiSettings(item || {});
    const id = String(item.id || entry.name || "repo-" + (index + 1)).trim();
    if (ids.has(id)) throw Error("Повторяющаяся запись: " + id + ".");
    if (dirs.has(entry.directory)) throw Error("Папка " + entry.directory + " уже занята другой записью.");
    if (names.has(entry.name)) throw Error("Имя runner " + entry.name + " уже занято другой записью.");
    ids.add(id); dirs.add(entry.directory); names.add(entry.name);
    return { ...entry, id };
  });
}
const launchDefaults = { autoConnect: true, ciAutoStart: true };
const launchPrefsVersion = 2;
let launch = { ...launchDefaults };
function validateLaunch(input) {
  if (!input || typeof input !== "object") throw Error("Некорректные настройки запуска.");
  const result = {};
  for (const key of Object.keys(launchDefaults)) {
    const value = input[key] ?? launchDefaults[key];
    if (typeof value !== "boolean")
      throw Error("Настройки запуска принимают только «включено» или «выключено».");
    result[key] = value;
  }
  return result;
}
async function startCiRepos({ attempts = 4, delayMs = 15000 } = {}) {
  for (const entry of ciRepos) {
    if (entry.enabled === false) continue;
    const runner = ciRunnerFor(entry.id);
    for (let attempt = 1; ; attempt++) {
      try {
        await runner.start(entry);
        break;
      } catch (error) {
        // Right after a Windows login WSL is often not up yet: retry before giving up.
        if (attempt >= attempts) {
          runner.update({ phase: "error", connected: false, busy: false,
            message: error.message + " Сборки можно запустить вручную на вкладке «Сборки GitHub»." });
          break;
        }
        runner.update({ phase: "connecting", connected: false, busy: false,
          message: "Готовим Linux-окружение, попытка " + attempt + " из " + (attempts - 1) + ": " + error.message });
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }
  }
}
app.setName("Worker Processor");
if (process.platform === "win32")
  app.setAppUserModelId("ru.difat.workerprocessor");
const loginController = createLoginController(app);
let backgroundLaunch = process.argv.includes("--background");
let window,
  tray,
  child,
  quitting = false,
  saved = {},
  snapshot = { phase: "stopped", connected: false, running: 0, paused: false };
const html = join(__dirname, "index.html");
const pageURL = pathToFileURL(html).href;
let directory;
const pendingConfig = "pending-config.json";
const configFiles = new Set(["config.json", "settings.json", "credential.bin", "device-ca.crt", "state/journal.json"]);
let configChange;
let processingAck;
let drainStopRequested = false;
function atomic(name, value) {
  const file = join(directory, name),
    temp = file + ".tmp";
  writeFileSync(temp, value, { mode: 0o600 });
  renameSync(temp, file);
}
function clearConfigChange() {
  rmSync(join(directory, pendingConfig), { force: true });
  configChange = undefined;
}
function restoreConfigFiles(change) {
  for (const [name, content] of Object.entries(change.previous)) {
    if (!configFiles.has(name)) throw Error("Неверный файл восстановления настроек.");
    if (content === null) rmSync(join(directory, name), { force: true });
    else atomic(name, Buffer.from(content, "base64"));
  }
}
function readConfigFiles(files) {
  return Object.fromEntries(Object.keys(files).map((name) => {
    const path = join(directory, name);
    return [name, existsSync(path) ? readFileSync(path).toString("base64") : null];
  }));
}
function writeConfigFiles(files) {
  for (const [name, content] of Object.entries(files)) {
    if (!configFiles.has(name)) throw Error("Неверный файл настроек.");
    atomic(name, Buffer.from(content, "base64"));
  }
}
function encodeConfigFiles(files) {
  return Object.fromEntries(Object.entries(files).map(([name, value]) =>
    [name, Buffer.from(value).toString("base64")]));
}
function ensureConfigAvailable() {
  if (configChange || processingAck) throw Error("Дождитесь применения предыдущих настроек.");
}
function updateWorkJournal(workDir, resetDeviceSettings) {
  const path = join(directory, "state", "journal.json");
  if ((!resetDeviceSettings && workDir === saved.workDir) || !existsSync(path)) return {};
  const journal = JSON.parse(readFileSync(path, "utf8"));
  if (journal.attempts?.length || journal.outbox?.length)
    throw Error("Сначала завершите задания и отправку результатов.");
  if (workDir !== saved.workDir) {
    remapWorkDirModels(journal, saved.workDir, workDir);
    delete journal.workVolume;
  }
  if (resetDeviceSettings) {
    delete journal.appliedSettings;
    journal.catalog = [];
  }
  return { "state/journal.json": JSON.stringify(journal) };
}
function queueConfigChange(files, workDir, resetDeviceSettings = false) {
  if (!child?.connected) throw Error("Обработчик ещё подключается. Повторите после подключения.");
  const change = { id: randomUUID(), phase: "waiting", files: encodeConfigFiles(files), workDir, resetDeviceSettings };
  atomic(pendingConfig, JSON.stringify(change));
  configChange = change;
  emit({ configChange: { phase: "waiting" }, drainReady: false });
  child.send({ type: "drain", enabled: true, id: change.id });
  return { ...publicSettings(), pending: true };
}
function waitForChild(current, ready) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error("Проверьте адрес, сертификат, токен и рабочую папку.")), 20000);
    function finish(error) {
      clearTimeout(timer);
      current.off("message", status);
      current.off("exit", exited);
      if (error) reject(error);
      else resolve();
    }
    function status(message) {
      if (ready(message)) finish();
      else if (message?.type === "status" && message.status.phase === "error")
        finish(Error(message.status.message));
    }
    function exited() { finish(Error("Обработчик завершился до применения настроек.")); }
    current.on("message", status);
    current.once("exit", exited);
  });
}
async function applyConfigChange(change) {
  try {
    if (!statSync(change.workDir).isDirectory()) throw Error("Рабочая папка недоступна.");
    const files = {
      ...change.files,
      ...encodeConfigFiles(updateWorkJournal(change.workDir, change.resetDeviceSettings)),
    };
    change.previous = readConfigFiles(files);
    atomic(pendingConfig, JSON.stringify(change));
    writeConfigFiles(files);
    saved = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
    await start();
    await waitForChild(child, (message) => message?.type === "status" &&
      message.status.connected && message.status.diskReady);
    clearConfigChange();
    child.send({ type: "drain", enabled: false });
    emit({ configChange: { phase: "applied", settings: publicSettings() } });
  } catch (error) {
    try {
      if (change.previous) {
        await stop();
        if (child) throw Error("Обработчик не остановился.");
        restoreConfigFiles(change);
        saved = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
      }
      if (!child) {
        await start();
        await waitForChild(child, (message) => message?.type === "status" &&
          message.status.connected && message.status.diskReady);
      }
      clearConfigChange();
      child.send({ type: "drain", enabled: false });
      emit({ configChange: { phase: "error", message: "Настройки не применены. Восстановлены прежние настройки. " + error.message } });
    } catch (restoreError) {
      emit({ configChange: { phase: "blocked", message: "Приём новых заданий приостановлен. " + restoreError.message + " Перезапустите Worker, чтобы повторить восстановление." } });
    }
  }
}
function emit(values) {
  snapshot = { ...snapshot, ...values };
  if (backgroundLaunch && values.phase === "error" && window) show();
  if (window && !window.isDestroyed())
    window.webContents.send("processor:status", snapshot);
  if (tray)
    tray.setToolTip(
      "Worker — " +
        (snapshot.connected
          ? "подключён"
          : snapshot.phase === "stopped"
            ? "остановлен"
            : "подключение"),
    );
}
function autostartState() {
  return {
    ...loginController.state(),
    platform: process.platform,
    legacyAgent: process.platform === "darwin" ? legacyLaunchAgent() : undefined,
    configured:
      existsSync(join(directory, "config.json")) &&
      existsSync(join(directory, "credential.bin")),
  };
}
function saveAutostartPreference() {
  const actual = loginController.state();
  if (actual.supported)
    atomic("autostart.json", JSON.stringify({ enabled: actual.enabled, executable: process.execPath }));
}
function restoreDesktopAutostart() {
  if (process.platform !== "win32" || !app.isPackaged || process.argv.includes("--smoke")) return;
  let previousExecutable;
  // Read only our named Run entry, including releases made before autostart.json existed.
  try {
    const output = execFileSync(join(process.env.SystemRoot || String.raw`C:\Windows`, "System32", "reg.exe"),
      ["query", String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, "/v", NAME],
      { encoding: "utf8", windowsHide: true, timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    previousExecutable = output.match(/REG_SZ\s+"([^"]+)"\s+--background\s*$/m)?.[1];
  } catch {}
  if (!previousExecutable) {
    try {
      const preference = JSON.parse(readFileSync(join(directory, "autostart.json"), "utf8"));
      if (preference.enabled === true && typeof preference.executable === "string")
        previousExecutable = preference.executable;
    } catch {}
  }
  try {
    loginController.restore(previousExecutable);
    saveAutostartPreference();
  } catch {
    snapshot.message = "Не удалось восстановить автозапуск. Проверьте настройку в приложении.";
  }
}
function setDesktopAutostart(enabled) {
  if (enabled && !autostartState().configured)
    throw Error("Сначала сохраните подключение к серверу.");
  // Two processors on one device token would compete for the same jobs.
  const legacy = process.platform === "darwin" ? legacyLaunchAgent() : undefined;
  if (enabled && legacy?.installed)
    throw Error(
      "Сначала удалите автозапуск терминального обработчика: launchctl bootout gui/" +
        (typeof process.getuid === "function" ? process.getuid() : "$(id -u)") +
        "/" + legacy.label + ".",
    );
  const actual = loginController.set(enabled);
  saveAutostartPreference();
  emit({ autostart: autostartState() });
  if (child?.connected)
    child.send({ type: "autostart-state", enabled: actual.enabled });
  return autostartState();
}
function publicSettings() {
  return { ...validateProcessing(saved), ...saved, launch, cpuCount: availableParallelism(), tokenSet: existsSync(join(directory, "credential.bin")) };
}
function cachedModelsView() {
  try {
    const journal = JSON.parse(readFileSync(join(directory, "state", "journal.json"), "utf8"));
    const os = require("node:os");
    let freeDiskBytes = 0, diskReady = false;
    if (saved.workDir) {
      try {
        const disk = require("node:fs").statfsSync(saved.workDir);
        freeDiskBytes = disk.bavail * disk.bsize;
        diskReady = true;
      } catch {}
    }
    return {
      environment: { online: false, os: process.platform === "win32" ? "windows" : process.platform,
        architecture: process.arch === "x64" ? "amd64" : process.arch, memoryBytes: os.totalmem(),
        freeMemoryBytes: os.freemem(), cpuCores: os.cpus().length, accelerator: "unknown",
        workDir: saved.workDir, freeDiskBytes, diskReady },
      catalog: (journal.catalog || []).map(({ files, ...entry }) => entry),
      installed: (journal.models || []).map(({ id, revision, state, purpose, minimumRamBytes }) =>
        ({ id, revision, state, purpose, minimumRamBytes })),
    };
  } catch { return undefined; }
}
function currentWhisperCpp() {
  if (saved.whisperCpp) return saved.whisperCpp;
  const configPath = join(directory, "config.json");
  if (existsSync(configPath)) {
    try {
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      if (typeof config.whisperCpp === "string") return config.whisperCpp;
    } catch {}
  }
  return undefined;
}
function currentFfmpeg() {
  if (typeof saved.ffmpeg === "string" && saved.ffmpeg) return saved.ffmpeg;
  const configPath = join(directory, "config.json");
  if (existsSync(configPath)) {
    try {
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      if (typeof config.ffmpeg === "string" && config.ffmpeg) return config.ffmpeg;
    } catch {}
  }
  return "ffmpeg";
}
function checkReadiness(capability) {
  if (capability !== "video" && capability !== "speech" && capability !== "generation")
    throw Error("Неизвестная проверка готовности.");
  const result =
    capability === "generation" ? generationEngine.readiness(saved) : capability === "video"
      ? videoReadiness(currentFfmpeg())
      : speechReadiness(currentWhisperCpp());
  const entry = { ...result, checkedAt: Date.now() };
  if (capability === "speech" && saved.whisperBuild)
    entry.build = saved.whisperBuild;
  saved.readiness = { ...(saved.readiness || {}), [capability]: entry };
  atomic("settings.json", JSON.stringify(saved, null, 2));
  return { capability, ...entry };
}
function resolveOnPath(bin) {
  if (typeof bin === "string" && (bin.includes("/") || bin.includes("\\"))) return bin;
  const name = typeof bin === "string" && bin ? bin : "ffmpeg";
  try {
    const locator = process.platform === "win32" ? "where.exe" : "which";
    const out = execFileSync(locator, [name], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 4000,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\r?\n/)[0];
    return out || name;
  } catch {
    return name;
  }
}

// Explorer/Electron on Windows do not inherit HKCU Path. Without this, the
// agent hello omits social.prepare.video even when the video chip is green.
function persistVideoBins() {
  refreshToolPath();
  const configPath = join(directory, "config.json");
  if (!existsSync(configPath)) return;
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return;
  }
  const ffmpeg = resolveOnPath(
    typeof config.ffmpeg === "string" && config.ffmpeg ? config.ffmpeg : currentFfmpeg(),
  );
  const ffprobe = resolveOnPath(
    typeof config.ffprobe === "string" && config.ffprobe
      ? config.ffprobe
      : siblingFfprobe(ffmpeg),
  );
  if (!commandAvailable(ffmpeg, ["-version"]) || !commandAvailable(ffprobe, ["-version"]))
    return;
  config.ffmpeg = ffmpeg;
  config.ffprobe = ffprobe;
  atomic("config.json", JSON.stringify(config, null, 2));
  saved.ffmpeg = ffmpeg;
  saved.ffprobe = ffprobe;
  const video = { ...videoReadiness(ffmpeg), checkedAt: Date.now() };
  saved.readiness = { ...(saved.readiness || {}), video };
  try {
    atomic("settings.json", JSON.stringify(saved, null, 2));
  } catch {}
}

function refreshToolPath() {
  if (process.platform !== "win32") {
    const parts = new Set((process.env.PATH || "").split(delimiter).filter(Boolean));
    for (const bin of homebrewBins) parts.add(bin);
    process.env.PATH = [...parts].join(delimiter);
    return;
  }
  try {
    const raw = execFileSync(
      join(process.env.SystemRoot || String.raw`C:\Windows`, "System32", "reg.exe"),
      ["query", String.raw`HKCU\Environment`, "/v", "Path"],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const match = /REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(raw);
    if (!match) return;
    const parts = new Set((process.env.PATH || "").split(";").filter(Boolean));
    for (const entry of match[1].split(";")) {
      const expanded = entry
        .trim()
        .replace(/%([^%]+)%/g, (_m, name) => process.env[name] || "%" + name + "%");
      if (expanded) parts.add(expanded);
    }
    process.env.PATH = [...parts].join(";");
  } catch {}
}
function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || error.message || "").trim();
          reject(new Error(detail || "Не удалось выполнить установку."));
        } else resolve(String(stdout || "").trim());
      },
    );
  });
}
function homebrewPrefix() {
  if (process.platform !== "darwin") return undefined;
  try {
    const prefix = execFileSync("brew", ["--prefix"], {
      encoding: "utf8",
      timeout: 15000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!prefix) return undefined;
    const bin = join(prefix, "bin");
    if (!(process.env.PATH || "").split(":").includes(bin))
      process.env.PATH = bin + ":" + (process.env.PATH || "");
    return prefix;
  } catch {
    return undefined;
  }
}
function requireHomebrew() {
  const prefix = homebrewPrefix();
  if (!prefix)
    throw Error(
      "Не найден Homebrew. Установите его с brew.sh, затем повторите установку зависимостей.",
    );
  return prefix;
}
async function installVideo() {
  if (process.platform === "darwin") {
    // Homebrew is the only ready arm64 build of FFmpeg with VideoToolbox.
    requireHomebrew();
    await run("brew", ["install", "ffmpeg"], 60 * 60 * 1000);
    const prefix = homebrewPrefix();
    const ffmpeg = prefix ? join(prefix, "bin", "ffmpeg") : undefined;
    if (!ffmpeg || !existsSync(ffmpeg))
      throw Error("Homebrew установил FFmpeg, но исполняемый файл не найден.");
    // Finder launches miss the shell PATH, so remember the exact binary.
    saved.ffmpeg = ffmpeg;
    return saveDependency("video", { ffmpeg, ffprobe: join(prefix, "bin", "ffprobe") });
  }
  if (process.platform !== "win32")
    throw Error("Установка зависимостей доступна только на Windows и macOS.");
  if (!commandAvailable("winget", ["--version"]))
    throw Error(
      "Не найден winget. Установите FFmpeg вручную: winget install Gyan.FFmpeg",
    );
  await run(
    "winget",
    [
      "install",
      "--id",
      "Gyan.FFmpeg",
      "--accept-source-agreements",
      "--accept-package-agreements",
      "--disable-interactivity",
      "--silent",
    ],
    30 * 60 * 1000,
  );
  refreshToolPath();
  return checkReadiness("video");
}
async function installGeneration() {
  emit({ generationInstall: { phase: "downloading", progress: 0 } });
  let lastProgress = 0;
  try {
    const engine = await generationEngine.install(directory, {
      onProgress: progress => {
        if (Date.now() - lastProgress > 250 || progress.phase !== "downloading") {
          lastProgress = Date.now();
          emit({ generationInstall: progress });
        }
      },
    });
    // Switch the saved executable only after extraction and a successful launch.
    saved.generationEngine = engine;
    atomic("settings.json", JSON.stringify(saved, null, 2));
    const configPath = join(directory, "config.json");
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      atomic("config.json", JSON.stringify({ ...config, stableDiffusion: engine.executable }, null, 2));
    }
    emit({ generationInstall: { phase: "ready", progress: 1 } });
    return checkReadiness("generation");
  } catch (error) {
    emit({ generationInstall: { phase: "error", progress: 0 } });
    const messages = {
      GENERATION_INSUFFICIENT_DISK: "Недостаточно места на диске для движка и распаковки.",
      GENERATION_PLATFORM_UNSUPPORTED: "Нужны Windows x64 с NVIDIA или Mac с Apple Silicon.",
      GENERATION_MACOS_VERSION: "Для официальной сборки движка нужна macOS 26 или новее. Скачивание не началось.",
      GENERATION_EXECUTABLE_UNAVAILABLE: "Движок не запустился. Проверьте драйвер NVIDIA или совместимость версии macOS.",
      GENERATION_HASH_MISMATCH: "Архив не прошёл проверку целостности. Повторите установку.",
      GENERATION_INSTALL_BUSY: "Движок уже устанавливается. Дождитесь завершения.",
    };
    throw Error(messages[error.message] || "Не удалось установить движок генерации. Проверьте соединение и повторите попытку.");
  }
}
const whisperCpuZipUrl =
  "https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-bin-x64.zip";
const whisperCudaZipUrl =
  "https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-cublas-12.4.0-bin-x64.zip";
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, (response) => {
      const redirect = [301, 302, 303, 307, 308].includes(response.statusCode);
      if (redirect) {
        response.resume();
        const location = response.headers.location;
        if (!location) return reject(new Error("Перенаправление без адреса."));
        return download(new URL(location, url).href, dest).then(resolve, reject);
      }
      if (response.statusCode !== 200) {
        response.resume();
        return reject(
          new Error("Не удалось скачать whisper.cpp (HTTP " + response.statusCode + ")."),
        );
      }
      pipeline(response, createWriteStream(dest, { flags: "wx", mode: 0o600 })).then(
        resolve,
        reject,
      );
    });
    request.on("error", reject);
    request.setTimeout(180000, () =>
      request.destroy(new Error("Тайм-аут скачивания whisper.cpp.")),
    );
  });
}
function findWhisperCli(root) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) stack.push(full);
      else if (/^whisper-cli(\.exe)?$/i.test(name)) return full;
    }
  }
  return undefined;
}
// Executable paths have to reach the processor config too, otherwise the child
// keeps looking for the tools in PATH and fails on Finder launches.
function saveDependency(capability, fields) {
  atomic("settings.json", JSON.stringify(saved, null, 2));
  const configPath = join(directory, "config.json");
  if (existsSync(configPath)) {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    atomic("config.json", JSON.stringify({ ...config, ...fields }, null, 2));
  }
  return checkReadiness(capability);
}
async function installSpeech() {
  if (process.platform === "darwin") {
    // Homebrew's whisper-cpp is built with Metal on Apple Silicon; no CUDA
    // variant exists for Mac, and the prebuilt release assets are Windows-only.
    requireHomebrew();
    await run("brew", ["install", "whisper-cpp"], 60 * 60 * 1000);
    const prefix = homebrewPrefix();
    const target = prefix ? join(prefix, "bin", "whisper-cli") : undefined;
    if (!target || !existsSync(target))
      throw Error("Homebrew установил whisper-cpp, но whisper-cli не найден.");
    saved.whisperCpp = target;
    saved.whisperBuild = "metal";
    return saveDependency("speech", { whisperCpp: saved.whisperCpp });
  }
  if (process.platform !== "win32")
    throw Error("Установка зависимостей доступна только на Windows и macOS.");
  const gpu = detectGpu();
  const useCuda = gpu.cuda === true;
  const kind = useCuda ? "cuda" : "cpu";
  const url = useCuda ? whisperCudaZipUrl : whisperCpuZipUrl;
  const toolsDir = join(directory, "tools");
  mkdirSync(toolsDir, { recursive: true, mode: 0o700 });
  const destDir = join(toolsDir, "whisper-" + kind);
  const staging = mkdtempSync(join(tmpdir(), "worker-whisper-"));
  const zip = join(staging, "whisper.zip");
  const extracted = join(staging, "extracted");
  mkdirSync(extracted, { recursive: true, mode: 0o700 });
  try {
    await download(url, zip);
    await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Expand-Archive -Path '" +
          zip.replace(/'/g, "''") +
          "' -DestinationPath '" +
          extracted.replace(/'/g, "''") +
          "' -Force",
      ],
      10 * 60 * 1000,
    );
    const found = findWhisperCli(extracted);
    if (!found) throw Error("В архиве whisper.cpp не найден whisper-cli.exe.");
    rmSync(destDir, { recursive: true, force: true });
    cpSync(extracted, destDir, { recursive: true });
    const target = findWhisperCli(destDir);
    if (!target) throw Error("Не удалось разместить whisper-cli.exe.");
    saved.whisperCpp = target;
    saved.whisperBuild = kind;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return saveDependency("speech", { whisperCpp: saved.whisperCpp });
}
async function stop() {
  if (!child) return;
  const current = child;
  if (current.connected) current.send({ type: "stop" });
  await new Promise((resolve) => {
    let timer = setTimeout(() => {
      emit({
        phase: "stopping",
        message: "Обработчик ещё завершает задания. Дождитесь остановки.",
      });
      resolve();
    }, 20000);
    current.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
async function start() {
  if (child) throw Error("Обработчик уже запущен.");
  if (
    !existsSync(join(directory, "config.json")) ||
    !existsSync(join(directory, "credential.bin"))
  )
    throw Error("Сначала сохраните подключение.");
  if (!safeStorage.isEncryptionAvailable())
    throw Error("Защищённое хранилище ОС недоступно.");
  persistVideoBins();
  const token = safeStorage.decryptString(
    readFileSync(join(directory, "credential.bin")),
  );
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  delete env.PROCESSOR_TOKEN;
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  const processChild = fork(join(__dirname, "../dist/desktop-worker.js"), [], {
    execPath: process.execPath,
    cwd: directory,
    env,
    windowsHide: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  child = processChild;
  emit({ phase: "connecting", message: "Подключаемся к серверу…" });
  processChild.on("message", (message) => {
    if (message && message.type === "status") {
      emit(message.status);
      if (configChange?.phase === "waiting" && message.status.drainReady &&
          configChange.id === message.status.drainId && !drainStopRequested) {
        drainStopRequested = true;
        emit({ configChange: { phase: "waiting", committing: true } });
        processChild.send({ type: "drain-stop", id: configChange.id });
      }
    } else if (message?.type === "drain-stopping" && configChange?.id === message.id) {
      configChange.phase = "applying";
      emit({ configChange: { phase: "applying" } });
      const change = configChange;
      processChild.once("exit", () => void applyConfigChange(change));
    } else if (message?.type === "drain-retry" && configChange?.id === message.id) {
      drainStopRequested = false;
      emit({ configChange: { phase: "waiting" } });
    }
    else if (
      message?.type === "autostart-request" &&
      typeof message.enabled === "boolean" &&
      typeof message.requestId === "string" &&
      message.requestId.length <= 64
    ) {
      let result;
      try {
        setDesktopAutostart(message.enabled);
        result = { ok: true };
      } catch {
        result = { ok: false };
      }
      if (processChild.connected)
        processChild.send({
          type: "autostart-result",
          requestId: message.requestId,
          ...result,
        });
    }
  });
  processChild.on("error", () =>
    emit({ phase: "error", message: "Не удалось запустить обработчик." }),
  );
  processChild.on("exit", () => {
    if (child === processChild) child = undefined;
    drainStopRequested = false;
    if (configChange?.phase === "waiting")
      emit({ configChange: { phase: "waiting", message: "Подключите Worker, чтобы продолжить ожидающее изменение." } });
    const failed = snapshot.phase === "error";
    emit({
      phase: failed ? "error" : "stopped",
      connected: false,
      running: 0,
      jobs: [],
      message: failed ? snapshot.message : "Обработчик остановлен.",
    });
  });
  processChild.send({
    type: "start",
    config: join(directory, "config.json"),
    token,
    draining: !!configChange,
    drainId: configChange?.id,
    autostartEnabled: autostartState().enabled,
  });
  return snapshot;
}
function show() {
  window.show();
  window.focus();
}
function handle(channel, callback) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url !== pageURL
    )
      throw Error("Недопустимый источник запроса.");
    try {
      return { ok: true, value: await callback(...args) };
    } catch (error) {
      return {
        ok: false,
        error: error.message || "Не удалось выполнить действие.",
      };
    }
  });
}
async function quit() {
  if (quitting) return;
  if (configChange?.phase === "applying" && snapshot.configChange?.phase !== "blocked") {
    emit({ message: "Дождитесь завершения применения настроек." });
    show();
    return;
  }
  if (configChange?.phase === "waiting" && child) {
    emit({ message: "Перед выходом отмените ожидающее изменение или дождитесь его применения." });
    show();
    return;
  }
  for (const runner of ciRunners.values()) {
    try { await runner.stop(); }
    catch (error) { emit({ message: error.message }); show(); return; }
  }
  await stop();
  if (child) {
    show();
    return;
  }
  quitting = true;
  app.quit();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_event, argv) => {
    if (window && !argv.includes("--background")) show();
  });
  app.whenReady().then(() => {
    directory = app.getPath("userData");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (existsSync(join(directory, pendingConfig))) {
      try {
        configChange = JSON.parse(readFileSync(join(directory, pendingConfig), "utf8"));
        if (configChange.phase === "applying") {
          restoreConfigFiles(configChange);
          clearConfigChange();
          snapshot.configChange = { phase: "error", message: "После перезапуска восстановлены прежние настройки." };
        } else {
          snapshot.configChange = { phase: "waiting" };
        }
      } catch {
        configChange = { phase: "blocked" };
        snapshot.configChange = {
          phase: "blocked",
          message: "Не удалось восстановить настройки. Проверьте доступ к файлам профиля Worker и перезапустите приложение.",
        };
      }
    }
    if (existsSync(join(directory, "settings.json"))) {
      try {
        saved = JSON.parse(
          readFileSync(join(directory, "settings.json"), "utf8"),
        );
      } catch {}
    }
    try { launch = validateLaunch(saved.launch || {}); } catch { launch = { ...launchDefaults }; }
    // Older profiles wrote autoConnect:false with the previous default, so a
    // normal window open sat idle until «Подключиться». Bring those in line once.
    if (Object.keys(saved).length && (saved.launchPrefsVersion || 1) < launchPrefsVersion) {
      launch = { ...launch, autoConnect: true };
      saved = { ...saved, launch, launchPrefsVersion };
      try { atomic("settings.json", JSON.stringify(saved, null, 2)); } catch {}
    }
    // A Finder / Explorer launch has no shell PATH; ffmpeg and Homebrew must still be found.
    refreshToolPath();
    if (process.platform === "darwin") {
      // Electron knows the login launch only after `ready`; without this a Mac
      // started at login would pop the window over the user's desktop.
      if (!backgroundLaunch)
        try {
          backgroundLaunch = Boolean(app.getLoginItemSettings().wasOpenedAtLogin);
        } catch {}
    }
    // Migrate previous releases once so the visible preferences match the runtime config.
    const processingConfig = join(directory, "config.json");
    if (configChange?.phase !== "blocked" && existsSync(processingConfig)) {
      try {
        const config = JSON.parse(readFileSync(processingConfig, "utf8"));
        const preferences = validateProcessing({ ...config, ...saved });
        saved = { ...saved, ...preferences };
        atomic("settings.json", JSON.stringify(saved, null, 2));
        atomic("config.json", JSON.stringify({ ...config, ...preferences, localSettings: true }, null, 2));
      } catch { snapshot.message = "Проверьте настройки обработки перед запуском."; }
    }
    try {
      if (existsSync(join(directory, "ci-settings.json"))) {
        const raw = JSON.parse(readFileSync(join(directory, "ci-settings.json"), "utf8"));
        ciRepos = validateCiRepos(Array.isArray(raw) ? raw : [raw]);
      }
    } catch { /* остаёмся на записи по умолчанию */ }
    restoreDesktopAutostart();
    window = new BrowserWindow({
      width: 1160,
      height: 820,
      minWidth: 620,
      minHeight: 620,
      show: !backgroundLaunch && !process.argv.includes("--smoke"),
      backgroundColor: "#10171e",
      title: "Worker Processor",
      icon: join(__dirname, "icon.png"),
      webPreferences: {
        preload: join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    snapshot.autostart = autostartState();
    snapshot.launch = launch;
    window.on("focus", () => emit({ autostart: autostartState() }));
    window.removeMenu();
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      if (url !== pageURL) event.preventDefault();
    });
    window.webContents.session.setPermissionRequestHandler(
      (_contents, _permission, callback) => callback(false),
    );
    window.on("close", (event) => {
      if (!quitting) {
        event.preventDefault();
        window.hide();
      }
    });
    const icon = nativeImage.createFromPath(
      join(
        __dirname,
        process.platform === "darwin" ? "trayTemplate.png" : "icon.png",
      ),
    );
    if (process.platform === "darwin") icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip("Worker Processor");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Открыть Worker", click: show },
        {
          label: "Пауза",
          click: () => {
            if (child?.connected && configChange?.phase !== "applying")
              child.send({ type: "pause", paused: true });
          },
        },
        {
          label: "Продолжить",
          click: () => {
            if (child?.connected && configChange?.phase !== "applying")
              child.send({ type: "pause", paused: false });
          },
        },
        { type: "separator" },
        { label: "Выйти", click: () => void quit() },
      ]),
    );
    tray.on("double-click", show);
    tray.on("click", show);
    handle("processor:ci-state", () => ({ repos: ciRepos.map(entry => ({ ...entry, status: ciRunners.get(entry.id)?.state || { phase: "stopped", connected: false, busy: false } })) }));
    handle("processor:ci-save", async input => {
      if (maintainingDisk) throw Error("Дождитесь завершения обслуживания диска сборок.");
      const next = validateCiRepos(input);
      for (const entry of ciRepos) {
        const runner = ciRunners.get(entry.id);
        if (!runner || !runner.child) continue;
        const target = next.find(item => item.id === entry.id);
        if (!target) throw Error("Остановите сборки перед удалением репозитория.");
        if (target.repository !== entry.repository || target.directory !== entry.directory || target.distribution !== entry.distribution || target.name !== entry.name)
          throw Error("Остановите сборки перед изменением подключения runner.");
        if (!target.enabled) await runner.stop();
      }
      ciRepos = next;
      atomic("ci-settings.json", JSON.stringify(ciRepos, null, 2));
      for (const entry of ciRepos) {
        if (!entry.enabled) continue;
        const runner = ciRunnerFor(entry.id);
        try { await runner.start(entry); }
        catch (error) { runner.update({ phase: "error", connected: false, busy: false, message: error.message }); }
      }
      return { repos: ciRepos.map(entry => ({ ...entry, status: ciRunners.get(entry.id)?.state || { phase: "stopped", connected: false, busy: false } })) };
    });
    handle("processor:ci-disk", input => inspectWslDisk(String(input?.distribution || ciRepos[0]?.distribution || "Worker-CI")));
    handle("processor:ci-retarget", input => {
      const distribution = String(input?.distribution || ciRepos[0]?.distribution || "Worker-CI");
      const busy = maintainingDisk || [...ciRunners.values()].some(runner => runner.child || ["idle", "busy", "connecting"].includes(runner.state.phase));
      return retargetWslDisk(distribution, { busy });
    });
    handle("processor:ci-check", input => ciRunnerFor(input.id).check(input));
    handle("processor:ci-install", input => ciRunnerFor(input.id).install(input));
    handle("processor:ci-register", (input, token) => ciRunnerFor(input.id).register(input, token));
    handle("processor:ci-start", id => {
      const entry = ciRepos.find(item => item.id === id);
      if (!entry) throw Error("Репозиторий не найден.");
      return ciRunnerFor(id).start(entry);
    });
    handle("processor:ci-stop", id => ciRunnerFor(id).stop());
    handle("processor:ci-clean", async id => {
      const entry = ciRepos.find(item => item.id === id);
      if (!entry) throw Error("Репозиторий не найден.");
      const result = await ciRunnerFor(id).clean(entry);
      return { result, status: ciRunnerFor(id).state };
    });
    handle("processor:ci-maintenance-status", async id => {
      const entry = ciRepos.find(item => item.id === id);
      if (!entry) throw Error("Репозиторий не найден.");
      return diskMaintenance.status(entry.distribution);
    });
    handle("processor:ci-maintenance-setup", async id => {
      const entry = ciRepos.find(item => item.id === id);
      if (!entry) throw Error("Репозиторий не найден.");
      return withDiskMaintenance(() => diskMaintenance.setup(entry.distribution));
    });
    handle("processor:launch", (input) => {
      ensureConfigAvailable();
      launch = validateLaunch({ ...launch, ...input });
      saved = { ...saved, launch, launchPrefsVersion };
      atomic("settings.json", JSON.stringify(saved, null, 2));
      emit({ launch });
      return publicSettings();
    });
    handle("processor:autostart", setDesktopAutostart);
    handle("processor:readiness", (capability) => checkReadiness(capability));
    handle("processor:install", async (capability) => {
      ensureConfigAvailable();
      if (child) throw Error("Остановите обработчик перед установкой зависимостей.");
      if (capability === "video") return installVideo();
      if (capability === "speech") return installSpeech();
      if (capability === "generation") return installGeneration();
      throw Error("Неизвестная зависимость.");
    });
    handle("processor:state", () => ({
      settings: publicSettings(),
      status: snapshot.models ? snapshot : { ...snapshot, models: cachedModelsView() },
    }));
    handle("processor:directory", async () => {
      const result = await dialog.showOpenDialog(window, {
        properties: ["openDirectory", "createDirectory"],
        title: "Рабочая папка обработки",
      });
      return result.canceled ? null : result.filePaths[0];
    });
    handle("processor:ci-reports-folder", async () => {
      const result = await dialog.showOpenDialog(window, {
        properties: ["openDirectory", "createDirectory"],
        title: "Папка отчётов сборки",
      });
      return result.canceled ? null : result.filePaths[0];
    });
    handle("processor:certificate", async () => {
      const result = await dialog.showOpenDialog(window, {
        properties: ["openFile"],
        filters: [{ name: "Публичный сертификат", extensions: ["crt", "pem"] }],
        title: "Сертификат Worker",
      });
      return result.canceled ? null : result.filePaths[0];
    });
    handle("processor:save", async (input) => {
      ensureConfigAvailable();
      const previousCa = join(directory, "device-ca.crt");
      const sameServer = saved.server &&
        [saved.server, saved.server + "/"].includes(String(input?.server).trim());
      const settings = validateSettings({
        ...input,
        caPath: input?.caPath || (sameServer && saved.fingerprint && existsSync(previousCa) ? previousCa : ""),
      });
      if (!safeStorage.isEncryptionAvailable())
        throw Error("Защищённое хранилище ОС недоступно.");
      if (!settings.token && !existsSync(join(directory, "credential.bin")))
        throw Error("Введите DEVICE-токен из панели.");
      if (
        !settings.token &&
        saved.deviceId &&
        (saved.deviceId !== settings.deviceId ||
          saved.server !== settings.server)
      )
        throw Error("При смене сервера или устройства нужен его токен.");
      const next = {
        ...saved,
        server: settings.server,
        deviceId: settings.deviceId,
        workDir: settings.workDir,
        ...validateProcessing({ ...saved, ...input }),
        fingerprint: settings.fingerprint,
        launch,
        modelTasks: validateModelTasks({ modelTasks: input.modelTasks ?? saved.modelTasks }),
      };
      const files = {
        "config.json": JSON.stringify({
          url: settings.server.replace("https:", "wss:") + "/api/v2/device/connect",
          deviceId: settings.deviceId,
          tlsCaFile: settings.ca ? previousCa : undefined,
          stateDir: join(directory, "state"),
          workDir: settings.workDir,
          ...validateProcessing({ ...saved, ...input }),
          ...(next.whisperCpp ? { whisperCpp: next.whisperCpp } : {}),
          ...(next.ffmpeg ? { ffmpeg: next.ffmpeg } : {}),
          ...(next.ffprobe ? { ffprobe: next.ffprobe } : {}),
          ...(next.generationEngine ? { stableDiffusion: next.generationEngine.executable } : {}),
          paused: false,
          localSettings: true,
        }, null, 2),
        "settings.json": JSON.stringify(next, null, 2),
      };
      if (settings.token) files["credential.bin"] = safeStorage.encryptString(settings.token);
      if (settings.ca) files["device-ca.crt"] = settings.ca;
      const reset = !!saved.deviceId && (saved.deviceId !== next.deviceId || saved.server !== next.server);
      if (child) return queueConfigChange(files, next.workDir, reset);
      if (saved.workDir) Object.assign(files, updateWorkJournal(next.workDir, reset));
      writeConfigFiles(encodeConfigFiles(files));
      saved = next;
      emit({ autostart: autostartState() });
      return publicSettings();
    });
    handle("processor:processing", async (input) => {
      ensureConfigAvailable();
      const next = validateProcessing(input);
      let workDir = saved.workDir;
      if (input.workDir && input.workDir !== saved.workDir && saved.server && saved.deviceId) {
        workDir = validateSettings({ ...saved, workDir: input.workDir }).workDir;
      }
      const files = {};
      const configPath = join(directory, "config.json");
      if (existsSync(configPath)) {
        const config = JSON.parse(readFileSync(configPath, "utf8"));
        files["config.json"] = JSON.stringify({ ...config, ...next, workDir, localSettings: true }, null, 2);
      }
      const updated = {
        ...saved,
        ...next,
        workDir,
        modelTasks: validateModelTasks({
          modelTasks: input.modelTasks ?? saved.modelTasks,
        }),
      };
      files["settings.json"] = JSON.stringify(updated, null, 2);
      if (child && workDir !== saved.workDir) return queueConfigChange(files, workDir);
      Object.assign(files, updateWorkJournal(workDir, false));
      if (child && !child.connected) throw Error("Обработчик не готов принять настройки.");
      const previous = readConfigFiles(files);
      let applied = false;
      try {
        writeConfigFiles(encodeConfigFiles(files));
        if (child) {
          const requestId = randomUUID();
          processingAck = requestId;
          const confirmation = waitForChild(child, (message) => message?.type === "processing-applied" && message.requestId === requestId);
          child.send({ type: "processing", settings: next, requestId });
          await confirmation;
          applied = true;
        }
      } catch (error) {
        restoreConfigFiles({ previous });
        if (child?.connected) child.send({ type: "processing", settings: validateProcessing(saved) });
        throw error;
      } finally {
        processingAck = undefined;
      }
      saved = updated;
      return { ...publicSettings(), applied };
    });
    handle("processor:start", () => {
      if (configChange && configChange.phase !== "waiting") ensureConfigAvailable();
      return start();
    });
    handle("processor:stop", async () => {
      ensureConfigAvailable();
      await stop();
      return snapshot;
    });
    handle("processor:cancel-config", () => {
      if (configChange?.phase !== "waiting" || drainStopRequested) throw Error("Настройки уже применяются.");
      clearConfigChange();
      if (child?.connected) child.send({ type: "drain", enabled: false });
      emit({ configChange: { phase: "cancelled" }, drainReady: false });
    });
    handle("processor:model", (request) => {
      ensureConfigAvailable();
      if (!child?.connected) throw Error("Обработчик не запущен.");
      if (!["install", "activate", "delete"].includes(request?.action))
        throw Error("Неизвестное действие с моделью.");
      if (request.action === "install" && !snapshot.connected)
        throw Error("Для установки модели подключите обработчик к серверу в разделе «К заданиям».");
      child.send({ type: "model", ...request });
      return snapshot;
    });
    handle("processor:pause", (paused) => {
      if (configChange?.phase === "applying" || drainStopRequested) throw Error("Дождитесь применения настроек.");
      if (typeof paused !== "boolean" || !child?.connected)
        throw Error("Обработчик не запущен.");
      child.send({ type: "pause", paused });
      return snapshot;
    });
    handle("processor:hide", () => {
      window.hide();
      return true;
    });
    handle("processor:quit", () => {
      void quit();
      return true;
    });
    window.loadFile(html).then(async () => {
      if (process.argv.includes("--smoke")) return;
      if (launch.ciAutoStart) void startCiRepos();
      if (configChange?.phase === "blocked") return;
      if (configChange?.phase !== "waiting" && snapshot.configChange?.phase !== "error" &&
          !backgroundLaunch && !(launch.autoConnect && autostartState().configured)) return;
      try {
        await start();
      } catch (error) {
        emit({
          phase: "error",
          message: error.message || "Не удалось восстановить подключение.",
        });
        show();
      }
    });
  });
  app.on("activate", () => {
    if (window) show();
  });
  app.on("window-all-closed", () => {});
  app.on("before-quit", (event) => {
    if (!quitting) {
      event.preventDefault();
      void quit();
    }
  });
}
