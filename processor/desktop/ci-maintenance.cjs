const { execFile } = require("node:child_process");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const {
  inspectWslDisk,
  findDiskFolder,
  terminateDistro,
  DISK_NAME,
} = require("./ci-wsl.cjs");

// The scheduled task "Worker-Processor-CompactVHD" is created once, elevated.
// Its /tr command points at a fixed request file, so a VHD that moved to another
// disk never requires re-elevation: the request is re-written before each run.
const TASK_NAME = "Worker-Processor-CompactVHD";
const HELPER_SCRIPT = "compact-vhd.ps1";
const REQUEST_FILE = "ci-compact-request.json";
const RESULT_FILE = "ci-compact-result.json";

function decode(value) {
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return String(value == null ? "" : value);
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

function defaultRun(exec = execFile) {
  return (exe, args, options = {}) =>
    new Promise(resolve => {
      exec(exe, args, { windowsHide: true, ...options }, (error, stdout, stderr) => {
        const code = error && typeof error.code === "number" ? error.code : error ? -1 : 0;
        resolve({ code, stdout: decode(stdout), stderr: decode(stderr) });
      });
    });
}
const defaultWait = ms => new Promise(resolve => setTimeout(resolve, ms));

// schtasks wants the whole command inside one /tr value with embedded quotes
// escaped as \" and the leading/trailing pair escaped the same way.
// /tr is limited to 261 characters, so the command must stay short: the helper
// is copied next to the request file (short temp path) and reads its request
// from its own folder instead of receiving a long -Request path.
function quoteInner(path) {
  return '\\"' + String(path).replace(/"/g, '\\"') + '\\"';
}
function taskRun(powershell, helper) {
  return [
    quoteInner(powershell), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", quoteInner(helper),
  ].join(" ");
}

function escapeSingleQuote(value) {
  return String(value).replace(/'/g, "''");
}
function setupScriptContent({ powershell, schtasks, helper, taskName = TASK_NAME }) {
  const tr = taskRun(powershell, helper);
  return [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    "  $tr = '" + tr + "'",
    "  & '" + escapeSingleQuote(schtasks) + "' /create /tn '" + escapeSingleQuote(taskName) +
      "' /tr $tr /sc once /st 00:00 /rl HIGHEST /f",
    "  exit $LASTEXITCODE",
    "} catch {",
    "  Write-Output $_.Exception.Message",
    "  exit 1",
    "}",
  ].join("\r\n");
}

function elevationCommand(powershell, setupScript) {
  const args = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + setupScript + '"';
  return [
    "Start-Process", "-Verb", "RunAs", "-Wait",
    "-FilePath", "'" + escapeSingleQuote(powershell) + "'",
    "-ArgumentList", "'" + escapeSingleQuote(args) + "'",
  ].join(" ");
}

function createDiskMaintenance(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env || process.env;
  const run = options.run || defaultRun();
  const wait = options.wait || defaultWait;
  const io = options.fs || fs;
    const terminate = options.terminate || terminateDistro;
  const powershell = options.powershell || powershellExe(env);
  const schtasks = options.schtasks || schtasksExe(env);
  const helper = options.helper || helperScript();
  const directory = options.directory || join(tmpdir(), "worker-compact");
  const taskName = options.taskName || TASK_NAME;
  const requestPath = () => options.requestPath || join(directory, REQUEST_FILE);
  const resultPath = () => options.resultPath || join(directory, RESULT_FILE);
  const setupPath = () => options.setupPath || join(directory, "ci-compact-setup.ps1");

  function vhdxOf(distribution) {
    const disk = inspectWslDisk(distribution, {
      platform,
      query: options.query,
      exists: options.exists,
      roots: options.roots,
    });
    if (!disk.supported) throw Error("Сжатие диска доступно только на Windows WSL.");
    const folder = findDiskFolder({
      registeredPath: disk.registeredPath,
      roots: options.roots,
      exists: options.exists,
    });
    if (!folder) throw Error(disk.message || "Не найден диск " + distribution + " (" + DISK_NAME + ").");
    return join(folder, DISK_NAME);
  }

  async function taskExists() {
    const result = await run(schtasks, ["/query", "/tn", taskName]);
    return result.code === 0;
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
    try { configured = await taskExists(); } catch { /* querying may be restricted */ }
    return { supported: true, distribution, vhdx, configured, needsSetup: Boolean(vhdx) && !configured, message };
  }

  async function setup(distribution) {
    if (platform !== "win32") throw Error("Сжатие диска доступно только на Windows WSL.");
    const vhdx = vhdxOf(distribution);
    io.mkdirSync(directory, { recursive: true });
    io.writeFileSync(
      requestPath(),
      JSON.stringify({ vhdx, resultPath: resultPath(), distribution }),
      "utf8",
    );
          // Copy the helper next to the request file so the scheduled task /tr uses a
          // short path and stays within schtasks' 261-char limit. The copy reads its
          // request from $PSScriptRoot, so a moved VHD still needs no re-elevation.
          const helperCopy = join(directory, HELPER_SCRIPT);
          io.copyFileSync(helper, helperCopy);
          const script = setupScriptContent({ powershell, schtasks, helper: helperCopy, taskName });
    io.writeFileSync(setupPath(), script, "utf8");
    await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", elevationCommand(powershell, setupPath())]);
    const configured = await taskExists();
    return {
      ...(await status(distribution)),
      setupRan: true,
      configured,
      message: configured
        ? "Сжатие диска настроено. Оно будет запускаться после сборок."
        : "Не удалось настроить сжатие. Подтвердите запуск от имени администратора.",
    };
  }

  async function compact(distribution) {
    if (platform !== "win32") throw Error("Сжатие диска доступно только на Windows WSL.");
    const vhdx = vhdxOf(distribution);
    if (!(await taskExists())) {
      const error = Error("Сначала настройте сжатие диска от имени администратора.");
      error.needsSetup = true;
      throw error;
    }
    io.mkdirSync(directory, { recursive: true });
    const file = resultPath();
    io.rmSync(file, { force: true });
    io.writeFileSync(
      requestPath(),
      JSON.stringify({ vhdx, resultPath: file, distribution }),
      "utf8",
    );
    // Release WSL handles before the elevated diskpart run.
        terminate(distribution);
    const started = await run(schtasks, ["/run", "/tn", taskName]);
    if (started.code !== 0) {
      throw Error("Не удалось запустить сжатие диска. Проверьте настройку от имени администратора.");
    }
    const timeoutMs = options.timeoutMs || 30 * 60 * 1000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (io.existsSync(file)) {
        try {
          const parsed = JSON.parse(io.readFileSync(file, "utf8"));
          io.rmSync(file, { force: true });
          const exitCode = Number(parsed.exitCode ?? 1);
          if (exitCode !== 0) throw Error(parsed.error || parsed.output || "Сжатие диска не завершилось.");
          return {
            vhdx,
            message: "Диск " + DISK_NAME + " сжат.",
            output: parsed.output || "",
            beforeBytes: Number(parsed.beforeBytes || 0),
            afterBytes: Number(parsed.afterBytes || 0),
          };
        } catch (error) {
          io.rmSync(file, { force: true });
          throw error;
        }
      }
      await wait(2000);
    }
    throw Error("Сжатие диска не завершилось за отведённое время.");
  }

  return { directory, powershell, schtasks, helper, status, setup, compact, vhdxOf };
}

module.exports = {
  TASK_NAME,
  HELPER_SCRIPT,
  REQUEST_FILE,
  RESULT_FILE,
  createDiskMaintenance,
  taskRun,
  setupScriptContent,
  elevationCommand,
  powershellExe,
  schtasksExe,
  helperScript,
};