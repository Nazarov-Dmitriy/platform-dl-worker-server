const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { inspectWslDisk, DISK_NAME } = require("./ci-wsl.cjs");

const TASK_NAME = "Worker-Processor-CompactVHD";
const TASK_DESCRIPTION = "Worker Processor WSL disk compaction v2";
const HELPER_SCRIPT = "compact-vhd.ps1";
const LAUNCHER_SCRIPT = "ci-compact-hidden.js";
const LAUNCHER = [
  "var args = WScript.Arguments;",
  "var shell = new ActiveXObject('WScript.Shell');",
  "var quote = String.fromCharCode(34);",
  "var command = quote + args.Item(0) + quote +",
  "  ' -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' + quote + args.Item(1) + quote;",
  "WScript.Quit(shell.Run(command, 0, true));",
].join("\r\n");
const REQUEST_FILE = "ci-compact-request.json";
const RESULT_FILE = "ci-compact-result.json";
const COMPACTION_ERRORS = {
  busy: "Диск WSL всё ещё используется. Закройте терминалы Worker-CI и повторите очистку.",
  inspect: "Не удалось прочитать размер файла диска WSL.",
  script: "Не удалось подготовить команды сжатия. Проверьте путь к файлу диска WSL.",
  diskpart: "Windows не смогла сжать диск WSL. Повторите очистку после завершения сборок.",
};

function decode(value) {
  if (!Buffer.isBuffer(value)) return String(value ?? "");
  if (value[1] === 0 || (value[0] === 255 && value[1] === 254))
    return value.toString("utf16le").replace(/^\uFEFF/, "");
  return value.toString("utf8");
}

function winRoot(env = process.env) {
  return env.SystemRoot || "C:\\Windows";
}
function powershellExe(env = process.env) {
  return join(winRoot(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
function schtasksExe(env = process.env) {
  return join(winRoot(env), "System32", "schtasks.exe");
}
function helperScript(dir = __dirname) {
  return join(dir, HELPER_SCRIPT);
}

function defaultRun(exe, args, options = {}) {
  return new Promise(resolve => {
    execFile(exe, args, { windowsHide: true, encoding: "buffer", ...options }, (error, stdout, stderr) => {
      const code = error && typeof error.code === "number" ? error.code : error ? -1 : 0;
      resolve({ code, stdout: decode(stdout), stderr: decode(stderr) });
    });
  });
}
const defaultWait = ms => new Promise(resolve => setTimeout(resolve, ms));
const psString = value => "'" + String(value).replace(/'/g, "''") + "'";

function setupScriptContent({ powershell, helper, launcher, wscript, taskName = TASK_NAME }) {
  const args = '//B //NoLogo "' + launcher + '" "' + powershell + '" "' + helper + '"';
  return [
    "$ErrorActionPreference = 'Stop'",
    "$action = New-ScheduledTaskAction -Execute " + psString(wscript) + " -Argument " + psString(args),
    "$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest",
    "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)",
    "Register-ScheduledTask -TaskName " + psString(taskName) +
      " -Action $action -Principal $principal -Settings $settings -Description " + psString(TASK_DESCRIPTION) + " -Force | Out-Null",
  ].join("\r\n");
}

function elevationCommand(powershell, setupScript) {
  const args = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + setupScript + '"';
  return [
    "$ErrorActionPreference = 'Stop'; $setup = Start-Process", "-Verb", "RunAs", "-Wait", "-PassThru", "-WindowStyle Hidden",
    "-FilePath", psString(powershell),
    "-ArgumentList", psString(args) + "; exit $setup.ExitCode",
  ].join(" ");
}

function createDiskMaintenance(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env || process.env;
  const run = options.run || defaultRun;
  const wait = options.wait || defaultWait;
  const io = options.fs || fs;
  const powershell = options.powershell || powershellExe(env);
  const schtasks = options.schtasks || schtasksExe(env);
  const wsl = join(winRoot(env), "System32", "wsl.exe");
  const wscript = join(winRoot(env), "System32", "wscript.exe");
  const helper = options.helper || helperScript();
  const directory = options.directory || join(tmpdir(), "worker-compact");
  const helperCopy = join(directory, HELPER_SCRIPT);
  const launcher = join(directory, LAUNCHER_SCRIPT);
  const taskName = options.taskName || TASK_NAME;
  const request = options.requestPath || join(directory, REQUEST_FILE);
  const resultFile = options.resultPath || join(directory, RESULT_FILE);
  const setupFile = options.setupPath || join(directory, "ci-compact-setup.ps1");

  function vhdxOf(distribution) {
    const disk = inspectWslDisk(distribution, {
      platform,
      query: options.query,
      exists: options.exists,
      roots: options.roots,
    });
    if (!disk.supported) throw Error("Сжатие диска доступно только на Windows WSL.");
    if (!disk.reachable) throw Error(disk.message || "Не найден диск " + distribution + " (" + DISK_NAME + ").");
    return join(disk.registeredPath, DISK_NAME);
  }

  async function taskConfigured() {
    const result = await run(schtasks, ["/query", "/tn", taskName, "/xml"]);
    return result.code === 0 &&
      result.stdout.includes("<Description>" + TASK_DESCRIPTION + "</Description>") &&
      !result.stdout.includes("<Enabled>false</Enabled>") &&
      io.existsSync(helperCopy);
  }

  async function status(distribution) {
    if (platform !== "win32") {
      return {
        supported: false, distribution, vhdx: "", configured: false, needsSetup: false,
        message: "Сжатие диска доступно только на Windows WSL.",
      };
    }
    let vhdx = "", message = "";
    try { vhdx = vhdxOf(distribution); } catch (error) { message = error.message; }
    let configured = false;
    try { configured = await taskConfigured(); } catch { /* Task Scheduler may be unavailable. */ }
    return { supported: true, distribution, vhdx, configured, needsSetup: Boolean(vhdx) && !configured, message };
  }

  async function setup(distribution) {
    vhdxOf(distribution);
    io.mkdirSync(directory, { recursive: true });
    io.copyFileSync(helper, helperCopy);
    io.writeFileSync(launcher, LAUNCHER, "ascii");
    const script = setupScriptContent({ powershell, helper: helperCopy, launcher, wscript, taskName });
    io.writeFileSync(setupFile, "\uFEFF" + script, "utf8");
    const result = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", elevationCommand(powershell, setupFile)]);
    const current = await status(distribution);
    const configured = result.code === 0 && current.configured;
    return {
      ...current,
      setupRan: true,
      configured,
      needsSetup: !configured,
      message: configured
        ? "Сжатие диска настроено. Оно будет запускаться после сборок."
        : "Не удалось настроить сжатие. Подтвердите запуск от имени администратора.",
    };
  }

  async function compact(distribution) {
    const vhdx = vhdxOf(distribution);
    if (!(await taskConfigured())) {
      const error = Error("Сначала настройте сжатие диска от имени администратора.");
      error.needsSetup = true;
      throw error;
    }
    // The existing scheduled task keeps its path when the app is updated.
    io.copyFileSync(helper, helperCopy);
    const trimmed = await run(wsl, ["--distribution", distribution, "--user", "root", "--exec", "/usr/sbin/fstrim", "/"], { timeout: 180000 });
    if (trimmed.code !== 0) throw Error("Не удалось передать свободные блоки диска Windows (TRIM, код " + trimmed.code + ").");

    const stopped = await run(wsl, ["--terminate", distribution], { timeout: 30000 });
    if (stopped.code !== 0) throw Error("Не удалось остановить " + distribution + " (код " + stopped.code + ").");
    const running = await run(wsl, ["--list", "--running", "--quiet"], { timeout: 10000 });
    if (running.code !== 0) throw Error("Не удалось проверить остановку " + distribution + ".");
    const activeDistributions = running.stdout.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
    if (activeDistributions.some(name => name.toLowerCase() === distribution.toLowerCase()))
      throw Error(distribution + " снова запустился. Закройте его терминалы и повторите очистку.");
    // The WSL VM can retain the stopped distro's VHDX until it shuts down.
    // Leave the VM running while any other distro is active.
    if (activeDistributions.length === 0) {
      const shutdown = await run(wsl, ["--shutdown"], { timeout: 30000 });
      if (shutdown.code !== 0) throw Error("Не удалось освободить файл диска WSL (код " + shutdown.code + ").");
    }

    const requestId = randomUUID();
    io.rmSync(resultFile, { force: true });
    io.writeFileSync(request, JSON.stringify({ vhdx, resultPath: resultFile, requestId }), "utf8");
    const started = await run(schtasks, ["/run", "/tn", taskName]);
    if (started.code !== 0)
      throw Error("Не удалось запустить задачу сжатия Windows (код " + started.code + "). Проверьте настройку сжатия.");

    const deadline = Date.now() + (options.timeoutMs || 30 * 60 * 1000);
    while (Date.now() < deadline) {
      if (io.existsSync(resultFile)) {
        const parsed = JSON.parse(io.readFileSync(resultFile, "utf8").replace(/^\uFEFF/, ""));
        if (parsed.requestId === requestId) {
          io.rmSync(resultFile, { force: true });
          if (parsed.exitCode !== 0 || !parsed.compacted) {
            if (parsed.errorCode === "busy" && activeDistributions.length > 0)
              throw Error("Диск сборок остаётся открыт. Завершите работу других дистрибутивов WSL и повторите очистку.");
            throw Error(Object.hasOwn(COMPACTION_ERRORS, parsed.errorCode) ? COMPACTION_ERRORS[parsed.errorCode] : "Windows не смогла сжать диск WSL.");
          }
          const { beforeBytes, afterBytes } = parsed;
          if (!Number.isSafeInteger(beforeBytes) || !Number.isSafeInteger(afterBytes) || beforeBytes <= 0 || afterBytes <= 0)
            throw Error("Windows не вернула размер диска после сжатия.");
          const freed = beforeBytes - afterBytes;
          const amount = freed < 1024 ** 3 / 100
            ? freed + " байт"
            : new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(freed / (1024 ** 3)) + " ГиБ";
          return {
            vhdx, beforeBytes, afterBytes,
            message: freed > 0 ? "Файл диска сборок уменьшился на " + amount + "."
              : "Сжатие завершено. Размер файла диска сборок не уменьшился.",
          };
        }
      }
      await wait(2000);
    }
    throw Error("Windows не вернула результат сжатия за отведённое время.");
  }

  return { directory, powershell, schtasks, helper, status, setup, compact, vhdxOf };
}

module.exports = {
  TASK_NAME, TASK_DESCRIPTION, HELPER_SCRIPT, REQUEST_FILE, RESULT_FILE,
  createDiskMaintenance, setupScriptContent, elevationCommand, powershellExe, schtasksExe, helperScript,
};
