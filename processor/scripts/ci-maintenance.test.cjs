const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createDiskMaintenance,
  taskRun,
  setupScriptContent,
  elevationCommand,
} = require("../desktop/ci-maintenance.cjs");

const registry = `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{guid}
    DistributionName    REG_SZ    Worker-CI
    BasePath    REG_SZ    G:\\worker\\data\\ci-wsl
    VhdFileName    REG_SZ    ext4.vhdx
`;
const vhdx = "G:\\worker\\data\\ci-wsl\\ext4.vhdx";

function memFs(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    files: store,
    mkdirSync() {},
    writeFileSync(path, data, encoding) { store.set(String(path), Buffer.isBuffer(data) ? data.toString("utf8") : String(data)); },
        copyFileSync(from, to) { const value = store.get(String(from)); if (value === undefined) throw Error("ENOENT: " + from); store.set(String(to), value); },
    readFileSync(path, encoding) { const value = store.get(String(path)); if (value === undefined) throw Error("ENOENT: " + path); return encoding === "utf8" ? String(value) : Buffer.from(String(value)); },
    existsSync(path) { return store.has(String(path)); },
    rmSync(path) { store.delete(String(path)); },
  };
}

function mirror(io) {
  const entries = {};
  return {
    exists: path => entries[String(path).toLowerCase()] === true || io.files.has(String(path)),
    query: () => registry,
    roots: [],
    terminate: () => { entries.terminate = "terminated"; },
  };
}

function recordRun(results) {
  const calls = [];
  return {
    calls,
    fn: async (exe, args, options) => {
      const key = exe + " " + (args || []).join(" ");
      calls.push({ exe, args: args ? [...args] : [], options });
      const result = results.find(item => item.exact ? item.exact === key : true) || results[0] || { code: 0, stdout: "", stderr: "" };
      return typeof result.fn === "function" ? result.fn(key) : { code: result.code ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    },
  };
}

test("status reports supported, configured and the resolved VHD path", async () => {
  const io = memFs();
  const mm = createDiskMaintenance({
    platform: "win32",
    fs: io,
    query: () => registry,
    roots: [],
    exists: () => true,
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    terminate: () => {},
    directory: "X:\\compact",
  });
  const status = await mm.status("Worker-CI");
  assert.equal(status.supported, true);
  assert.equal(status.configured, true);
  assert.equal(status.vhdx.toLowerCase(), vhdx.toLowerCase());
  assert.equal(status.needsSetup, false);
});

test("status flags needsSetup when the scheduled task is missing", async () => {
  const mm = createDiskMaintenance({
    platform: "win32",
    fs: memFs(),
    query: () => registry,
    roots: [],
    exists: () => true,
    run: async () => ({ code: 1, stdout: "", stderr: "" }),
    terminate: () => {},
    directory: "X:\\compact",
  });
  const status = await mm.status("Worker-CI");
  assert.equal(status.needsSetup, true);
});

test("status is unsupported off Windows with a plain message", async () => {
  const mm = createDiskMaintenance({ platform: "linux", run: async () => ({ code: 0 }) });
  const status = await mm.status("Worker-CI");
  assert.equal(status.supported, false);
  assert.match(status.message, /только на Windows WSL/);
});

test("setup writes the request file and installs an elevated schtasks entry", async () => {
  const io = memFs({ "X:\\source\\compact-vhd.ps1": "# helper" });
  const run = recordRun([{ code: 0, stdout: "", stderr: "" }]);
  const mm = createDiskMaintenance({
    platform: "win32",
    fs: io,
    query: () => registry,
    roots: [],
    exists: () => true,
    run: run.fn,
    terminate: () => {},
    powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    schtasks: "C:\\Windows\\System32\\schtasks.exe",
    helper: "X:\\source\\compact-vhd.ps1",
    directory: "X:\\compact",
  });
  const result = await mm.setup("Worker-CI");
  assert.equal(result.configured, true);
  const request = JSON.parse(io.files.get("X:\\compact\\ci-compact-request.json"));
  assert.equal(request.vhdx.toLowerCase(), vhdx.toLowerCase());
  assert.equal(request.distribution, "Worker-CI");
  // The helper is copied next to the request; the /tr must stay under 261 chars.
  assert.equal(io.files.get("X:\\compact\\compact-vhd.ps1"), "# helper");
  const query = run.calls.find(call => call.args.includes("/query"));
  assert.ok(query, "scheduled task existence is queried");
  const elevated = run.calls.find(call => call.args.includes("-Command"));
  assert.ok(elevated, "an elevated PowerShell command is launched");
  assert.match(elevated.args.join(" "), /RunAs/);
  const setupScript = io.files.get("X:\\compact\\ci-compact-setup.ps1") || "";
  assert.match(setupScript, /\/create/);
  assert.match(setupScript, /\/rl HIGHEST/);
  assert.match(setupScript, /\/sc once \/st 00:00/);
  assert.match(setupScript, /X:\\compact\\compact-vhd.ps1/);
  assert.doesNotMatch(setupScript, /-Request/);
});

test("compact rewrites the request, terminates the distro, runs the task and reads the result", async () => {
  const io = memFs();
  const mirror = { terminated: [] };
  const compiled = JSON.stringify({
    exitCode: 0, compacted: true, beforeBytes: 1234, afterBytes: 567,
    output: "successfully compacted the virtual disk file", error: "",
  });
  const run = recordRun([
    { exact: "C:\\schtasks /query /tn Worker-Processor-CompactVHD", code: 0 },
    { exact: "C:\\schtasks /run /tn Worker-Processor-CompactVHD", code: 0 },
  ]);
  const mm = createDiskMaintenance({
    platform: "win32",
    fs: io,
    query: () => registry,
    roots: [],
    exists: () => true,
    run: run.fn,
    wait: async () => {
      io.files.set("X:\\compact\\ci-compact-result.json", compiled);
    },
    terminate: name => mirror.terminated.push(name),
    schtasks: "C:\\schtasks",
    directory: "X:\\compact",
  });
  const result = await mm.compact("Worker-CI");
  assert.equal(result.beforeBytes, 1234);
  assert.equal(result.afterBytes, 567);
  assert.match(result.message, /сжат/);
  assert.deepEqual(mirror.terminated, ["Worker-CI"]);
  assert.equal(io.files.has("X:\\compact\\ci-compact-result.json"), false);
});

test("taskRun and setup script quote embedded quotes without breaking schtasks", () => {
  const tr = taskRun('C:\\Windows\\powershell.exe', 'C:\\dir name\\compact-vhd.ps1');
  assert.match(tr, /\\"/);
  assert.ok(tr.length < 200, "task run string must stay under schtasks /tr limit: " + tr.length);
  const script = setupScriptContent({
    powershell: "C:\\Windows\\powershell.exe",
    schtasks: "C:\\Windows\\schtasks.exe",
    helper: "C:\\dir name\\compact-vhd.ps1",
    taskName: "Worker-Processor-CompactVHD",
  });
  assert.match(script, /\/rl HIGHEST \/f/);
  assert.match(script, /\/sc once \/st 00:00/);
  const elevation = elevationCommand("C:\\Windows\\powershell.exe", "C:\\dir name\\setup.ps1");
  assert.match(elevation, /Start-Process/);
  assert.match(elevation, /-Verb RunAs/);
});