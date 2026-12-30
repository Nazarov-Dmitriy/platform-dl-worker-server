const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { CiRunner, validateCiSettings, command, releasePackage, parseRunnerActivity, CHECK, INSTALL, REGISTER, RUN, STEP, STOP, STOP_IF_IDLE, PRUNE, EXTRACT } = require("../desktop/ci-runner.cjs");
const { validateReportsDirectory, parseExtractOutput, applyJobReport, REPORT_TXT, REPORT_LOG, REPORT_META } = require("../desktop/ci-reports.cjs");
const input = { repository: "owner/repo", distribution: "Ubuntu", directory: "/home/worker/runner folder", name: "worker-build", enabled: false };
const ready = { code: 0, output: "registered\nrepository:https://github.com/owner/repo\ninstalled\n" };
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  return child;
}
test("settings reject shell injection, non Linux work directories and Docker internal distro", () => {
  assert.deepEqual(validateCiSettings(input, "win32"), input);
  for (const bad of [{ repository: "owner/repo;echo" }, { directory: "/home/x/../other" }, { directory: "/" }, { directory: "/home/x/$(id)" }, { directory: "C:\\runner" }, { distribution: "docker-desktop" }, { distribution: "Ubuntu --user root" }, { name: "a\nb" }])
    assert.throws(() => validateCiSettings({ ...input, ...bad }, "win32"));
  assert.throws(() => validateCiSettings(input, "darwin"));
});
test("Windows uses explicit WSL distro; path and values stay positional arguments", () => {
  const spec = command(input, "constant script", ["extra"], "win32");
  assert.deepEqual(spec.args, ["--distribution", "Ubuntu", "--exec", "bash", "-c", "constant script", "worker-ci", input.directory, "extra"]);
  assert.equal(command(input, "constant", [], "linux").executable, "/bin/bash");
});
test("a moved WSL disk asks to update the path instead of reinstalling the runner", async () => {
  const runner = new CiRunner({
    platform: "win32",
    run: async () => ({ code: 1, output: "" }),
    inspectDisk: () => ({ needsRetarget: true, reachable: false, message: "Пути не совпадают: диск WSL смотрит в старую папку. Runner уже установлен — обновите путь." }),
  });
  await assert.rejects(runner.check(input), /Пути не совпадают/);
});
test("preflight errors are actionable and never expose raw stderr or server output", async () => {
  for (const code of [41, 42, 43, 44, 45, 46, 99]) {
    const runner = new CiRunner({ platform: "win32", run: async () => ({ code, output: "secret-example" }) });
    await assert.rejects(runner.check(input), error => !error.message.includes("secret-example"));
  }
  const runner = new CiRunner({ run: async () => ({ code: 0, output: ready.output.replace("owner/repo", "other/repo") }) });
  await assert.rejects(runner.check(input), /другого репозитория/);
});
test("registration token is passed only through stdin and not retained in state or command", async () => {
  const requests = [];
  const runner = new CiRunner({ platform: "win32", run: async (spec, options) => {
    requests.push({ spec, options });
    return spec.args.includes(REGISTER) ? { code: 0, output: "" } : { code: 0, output: requests.length < 2 ? "installed\n" : ready.output };
  } });
  const token = "TEMPORARY_TEST_REGISTRATION_TOKEN";
  await runner.register(input, token);
  const request = requests.find(item => item.spec.args.includes(REGISTER));
  assert.equal(request.options.input, token + "\n");
  assert.ok(!JSON.stringify(request.spec).includes(token));
  assert.ok(!JSON.stringify(runner.state).includes(token));
  await assert.rejects(runner.register(input, token + "\n"), /временный/);
});
test("official package requires exact GitHub asset URL and SHA256", async () => {
  const filename = "actions-runner-linux-x64-2.999.0.tar.gz";
  const release = { tag_name: "v2.999.0", assets: [{ name: filename, browser_download_url: "https://github.com/actions/runner/releases/download/v2.999.0/" + filename, digest: "sha256:" + "a".repeat(64) }] };
  const fetcher = async () => ({ ok: true, json: async () => release });
  assert.equal((await releasePackage(fetcher)).checksum, "a".repeat(64));
  delete release.assets[0].digest;
  await assert.rejects(releasePackage(fetcher), /SHA-256/);
  release.body = "* " + filename + " " + "b".repeat(64);
  assert.equal((await releasePackage(fetcher)).checksum, "b".repeat(64));
  release.assets[0].browser_download_url = "https://example.invalid/runner.tgz";
  await assert.rejects(releasePackage(fetcher), /Официальный/);
});
test("runner status handles split output, duplicate start and refuses to interrupt an active build", async () => {
  const child = fakeChild(); let spawned = 0;
  const runner = new CiRunner({ platform: "win32", run: async () => ready, spawnProcess: () => { spawned++; return child; } });
  assert.equal((await runner.start(input)).phase, "connecting");
  child.stdout.write("Listening for "); child.stdout.write("Jobs\n");
  assert.equal(runner.state.phase, "idle");
  await runner.start(input); assert.equal(spawned, 1);
  child.stdout.write("Running job: example-test\n");
  assert.equal(runner.state.busy, true);
  await assert.rejects(runner.stop(), /example-test.*выполняется/);
  child.stdout.write("Job example-test completed with result: Failed\n");
  assert.equal(runner.state.busy, false);
  child.stdout.write("Retrying until reconnected\n");
  assert.equal(runner.state.connected, false);
  child.emit("close", 1);
  assert.equal(runner.state.phase, "error");
  assert.equal(runner.child, null);
});
test("a runner that already holds the folder lock is shown as running", async () => {
  let spawned = 0;
  const runner = new CiRunner({ platform: "win32", run: async () => ({ code: 0, output: ready.output + "running\n" }), spawnProcess: () => { spawned++; return fakeChild(); } });
  const status = await runner.start(input);
  assert.equal(spawned, 0);
  assert.equal(status.phase, "idle");
  assert.match(status.message, /уже запущен/);
  const child = fakeChild();
  const second = new CiRunner({ platform: "win32", run: async () => ready, spawnProcess: () => child });
  await second.start(input);
  child.emit("close", 73);
  assert.equal(second.state.phase, "idle");
  assert.match(second.state.message, /уже запущен/);
});
test("a launcher that detaches and exits 0 is confirmed as running, not reported as stopped", async () => {
  const newline = String.fromCharCode(10);
  const child = fakeChild();
  let running = false;
  const runner = new CiRunner({ platform: "win32", spawnProcess: () => child,
    run: async () => ({ code: 0, output: ready.output + (running ? "running" + newline : "") }) });
  await runner.start(input);
  assert.equal(runner.state.phase, "connecting");
  // setsid detaches the listener, so the launcher exits 0 while the runner keeps working.
  running = true;
  child.emit("close", 0);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(runner.state.phase, "idle");
  assert.equal(runner.state.connected, true);
  const gone = new CiRunner({ platform: "win32", spawnProcess: () => fakeChild(), run: async () => ready });
  await gone.start(input);
  gone.child.emit("close", 0);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(gone.state.phase, "stopped");
});
test("runner operation lock prevents simultaneous registration or installation", async () => {
  const runner = new CiRunner();
  runner.operation = true;
  await assert.rejects(runner.start(input), /предыдущего/);
  await assert.rejects(runner.install(input), /предыдущего/);
  await assert.rejects(runner.register(input, "TEST_REGISTRATION_TOKEN"), /предыдущего/);
});
test("stop targets only the owned process group and waits for confirmed exit", async () => {
  const child = fakeChild();
  const runner = new CiRunner({ platform: "win32", spawnProcess: () => child, run: async spec => {
    if (spec.args.includes(STOP)) { setImmediate(() => child.emit("close", 0)); return { code: 0 }; }
    return ready;
  } });
  await runner.start(input);
  const result = await runner.stop();
  assert.equal(result.phase, "stopped"); assert.equal(runner.child, null);
});
test("runner activity keeps only the current job and step name", () => {
  const running = parseRunnerActivity("WRITE LINE: Running job: test\nProcessing step: DisplayName='Run Java quality gate'");
  assert.equal(running.mode, "busy");
  assert.equal(running.job, "test");
  assert.equal(running.step, "Run Java quality gate");
  const done = parseRunnerActivity("WRITE LINE: Job test completed with result: Succeeded\nProcessing step: DisplayName='Post Run actions/checkout@v4'");
  assert.equal(done.mode, "idle");
  assert.equal(done.completed, true);
  assert.equal(done.result, "Succeeded");
  assert.equal(done.step, "");
});
test("reports folder is optional, Windows-absolute and never parent traversal", () => {
  assert.equal(validateReportsDirectory("", "win32"), "");
  assert.equal(validateReportsDirectory("H:/my project/LRIGHT/front/system/ci-reports", "win32"), "H:\\my project\\LRIGHT\\front\\system\\ci-reports");
  assert.throws(() => validateReportsDirectory("/home/worker/reports", "win32"), /Windows/);
  assert.throws(() => validateReportsDirectory("H:\\repo\\..\\other", "win32"), /уровень/);
  assert.equal(validateReportsDirectory("/home/worker/ci-reports", "linux"), "/home/worker/ci-reports");
});
test("extract output keeps the result and error body", () => {
  const parsed = parseExtractOutput("result:Failed\njob:test\n---\n[ERROR] AvoidStarImport\n");
  assert.equal(parsed.result, "Failed");
  assert.equal(parsed.job, "test");
  assert.match(parsed.body, /AvoidStarImport/);
});
test("a failed job report does not delete README, and success removes only report files", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-reports-"));
  fs.writeFileSync(path.join(dir, "README.md"), "keep\n");
  fs.writeFileSync(path.join(dir, REPORT_LOG), "old runner json\n");
  applyJobReport(dir, { result: "Failed", body: "[ERROR] boom", job: "test", repository: "owner/repo", at: "2026-12-27T13:00:00.000Z" });
  assert.match(fs.readFileSync(path.join(dir, REPORT_TXT), "utf8"), /boom/);
  assert.equal(fs.existsSync(path.join(dir, REPORT_LOG)), false);
  assert.match(fs.readFileSync(path.join(dir, REPORT_META), "utf8"), /owner\/repo/);
  applyJobReport(dir, { result: "Succeeded" });
  assert.equal(fs.existsSync(path.join(dir, REPORT_TXT)), false);
  assert.equal(fs.existsSync(path.join(dir, REPORT_META)), false);
  assert.equal(fs.readFileSync(path.join(dir, "README.md"), "utf8"), "keep\n");
});
test("a running runner can take a reports folder without respawn", async () => {
  const child = fakeChild();
  const runner = new CiRunner({ platform: "win32", run: async () => ready, spawnProcess: () => child });
  await runner.start(input);
  child.stdout.write("Listening for Jobs\n");
  await runner.start({ ...input, reportsDirectory: "H:\\reports" });
  assert.equal(runner.child, child);
  assert.equal(runner.activeSettings.reportsDirectory, "H:\\reports");
});
test("failed job writes the compressed report and success clears it", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-job-report-"));
  fs.writeFileSync(path.join(dir, "README.md"), "keep\n");
  const child = fakeChild();
  let extracts = 0;
  const runner = new CiRunner({
    platform: "win32",
    now: () => Date.parse("2026-12-27T13:00:00Z"),
    run: async spec => {
      if (!spec.args.includes(EXTRACT)) return ready;
      extracts += 1;
      return extracts === 1
        ? { code: 0, output: "result:Failed\njob:test\n---\n[ERROR] AvoidStarImport\n" }
        : { code: 0, output: "result:Succeeded\njob:test\n---\n" };
    },
    spawnProcess: () => child,
  });
  await runner.start({ ...input, reportsDirectory: dir });
  child.stdout.write("Listening for Jobs\n");
  child.stdout.write("Running job: test\n");
  child.stdout.write("Job test completed with result: Failed\n");
  for (let i = 0; i < 40 && !fs.existsSync(path.join(dir, REPORT_TXT)); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(fs.readFileSync(path.join(dir, REPORT_TXT), "utf8"), /AvoidStarImport/);
  child.stdout.write("Running job: test\n");
  child.stdout.write("Job test completed with result: Succeeded\n");
  for (let i = 0; i < 40 && fs.existsSync(path.join(dir, REPORT_TXT)); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(fs.existsSync(path.join(dir, REPORT_TXT)), false);
  assert.equal(fs.readFileSync(path.join(dir, "README.md"), "utf8"), "keep\n");
});
test("a later successful job keeps the failure report written before cleanup", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-job-keep-"));
  fs.writeFileSync(path.join(dir, "README.md"), "keep\n");
  const child = fakeChild();
  const runner = new CiRunner({
    platform: "win32",
    now: () => Date.parse("2026-12-27T13:00:00Z"),
    run: async spec => spec.args.includes(EXTRACT)
      ? { code: 0, output: "result:Failed\njob:test\n---\n[ERROR] Surefire boom\n" }
      : ready,
    spawnProcess: () => child,
  });
  await runner.start({ ...input, reportsDirectory: dir });
  child.stdout.write("Listening for Jobs\n");
  child.stdout.write("Running job: test\n");
  child.stdout.write("Job test completed with result: Failed\n");
  for (let i = 0; i < 40 && !fs.existsSync(path.join(dir, REPORT_TXT)); i++) await new Promise(resolve => setTimeout(resolve, 5));
  child.stdout.write("Running job: deploy-checks / deploy-checks\n");
  child.stdout.write("Job deploy-checks / deploy-checks completed with result: Succeeded\n");
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.match(fs.readFileSync(path.join(dir, REPORT_TXT), "utf8"), /Surefire boom/);
  assert.equal(fs.readFileSync(path.join(dir, "README.md"), "utf8"), "keep\n");
});
test("extract treats a later success of the same plan as the earlier failure", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-plan-"));
  fs.mkdirSync(path.join(dir, "_diag"));
  fs.writeFileSync(path.join(dir, "_diag", "Runner_test.log"), [
    "Job request 0 for plan bda6c2a0-f822-852a-a9fe-554a35ecce1f job e490dfef-379c-5434-8dd5-ce4704084444 received.",
    "WRITE LINE: 2026-12-27 18:08:03Z: Running job: test",
    "WRITE LINE: 2026-12-27 18:24:43Z: Job test completed with result: Failed",
    "Job request 0 for plan bda6c2a0-f822-852a-a9fe-554a35ecce1f job 9d900b2d-a2a0-5411-a247-e8a150011feb received.",
    "WRITE LINE: 2026-12-27 18:24:46Z: Running job: deploy-checks / deploy-checks",
    "WRITE LINE: 2026-12-27 18:26:17Z: Job deploy-checks / deploy-checks completed with result: Succeeded",
    "",
  ].join("\n"));
  const script = path.join(__dirname, "../desktop/ci-extract.py");
  let result;
  if (process.platform === "win32") {
    const remote = "/tmp/ci-plan-test";
    const prep = spawnSync("wsl.exe", ["--distribution", "Worker-CI", "--user", "worker", "--exec", "bash", "-lc", "rm -rf " + remote + " && mkdir -p " + remote + "/_diag && cat > " + remote + "/_diag/Runner_test.log"], {
      encoding: "utf8",
      windowsHide: true,
      input: fs.readFileSync(path.join(dir, "_diag", "Runner_test.log")),
    });
    assert.equal(prep.status, 0, prep.stderr || prep.error?.message);
    result = spawnSync("wsl.exe", ["--distribution", "Worker-CI", "--user", "worker", "--exec", "python3", "-", remote], {
      encoding: "utf8",
      windowsHide: true,
      input: fs.readFileSync(script),
    });
  } else {
    result = spawnSync("python3", [script, dir], { encoding: "utf8", windowsHide: true });
  }
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /^result:Failed$/m);
  assert.match(result.stdout, /^job:test$/m);
});
function runExtract(dir) {
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const script = path.join(__dirname, "../desktop/ci-extract.py");
  for (const [cmd, ...args] of [["py", "-3"], ["python3"], ["python"]]) {
    const result = spawnSync(cmd, [...args, script, dir], { encoding: "utf8", windowsHide: true });
    if (result.error && result.error.code === "ENOENT") continue;
    return result;
  }
  assert.fail("python3 not found");
}

test("extract report is the surefire failure without passing tests or step log", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-extract-"));
  const reports = path.join(dir, "_work", "LRIGHT-server", "target", "surefire-reports");
  fs.mkdirSync(reports, { recursive: true });
  fs.mkdirSync(path.join(dir, "_diag", "blocks"), { recursive: true });
  fs.writeFileSync(path.join(reports, "ChannelPostPublishedScenarioTest.txt"), [
    "-------------------------------------------------------------------------------",
    "Test set: ru.dmitriy.server.web_services.channel.notification.publication.ChannelPostPublishedScenarioTest",
    "-------------------------------------------------------------------------------",
    "Tests run: 6, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.500 s <<< FAILURE! -- in ru.dmitriy.server.web_services.channel.notification.publication.ChannelPostPublishedScenarioTest",
    "ru.dmitriy.server.web_services.channel.notification.publication.ChannelPostPublishedScenarioTest.diagnosticAllowsSampleWhenPostIsMissing -- Time elapsed: 0.006 s <<< FAILURE!",
    "org.opentest4j.AssertionFailedError: expected: <null> but was: <NotificationImage[url=https://example.test/api/notifications/public/diagnostic-cover.jpg]>",
    "	at org.junit.jupiter.api.Assertions.assertNull(Assertions.java:297)",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(reports, "TEST-ChannelPostPublishedScenarioTest.xml"), [
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
    "<testsuite name=\"ChannelPostPublishedScenarioTest\" tests=\"6\" failures=\"1\">",
    "  <testcase classname=\"ru.dmitriy.server.web_services.channel.notification.publication.ChannelPostPublishedScenarioTest\" name=\"diagnosticAllowsSampleWhenPostIsMissing\">",
    "    <failure message=\"expected: &lt;null&gt; but was: &lt;NotificationImage[...]&gt;\">duplicate xml body</failure>",
    "  </testcase>",
    "</testsuite>",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(reports, "ProgressServiceImplTest.txt"), "Tests run: 13, Failures: 0, Errors: 0, Skipped: 0\n");
  fs.writeFileSync(path.join(dir, "_diag", "blocks", "1.log"), [
    "[INFO] Tests run: 13, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 3.466 s -- in ru.dmitriy.server.web_services.shared.progress.service.ProgressServiceImplTest",
    "[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.207 s -- in ru.dmitriy.server.websocket.WsOriginPolicyTest",
    "[ERROR] Surefire is going to kill self fork JVM. The exit has elapsed 30 seconds after System.exit(0).",
    "[INFO] Results:",
    "[ERROR] Failures:",
    "[ERROR]   ChannelPostPublishedScenarioTest.diagnosticAllowsSampleWhenPostIsMissing:135 expected: <null>",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "_diag", "Runner_test.log"), "WRITE LINE: Job test completed with result: Failed\n");
  const result = runExtract(dir);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /^result:Failed$/m);
  assert.match(result.stdout, /=== Tests ===/);
  assert.match(result.stdout, /diagnosticAllowsSampleWhenPostIsMissing/);
  assert.match(result.stdout, /surefire-reports\/ChannelPostPublishedScenarioTest\.txt/);
  assert.doesNotMatch(result.stdout, /=== Log ===/);
  assert.doesNotMatch(result.stdout, /ProgressServiceImplTest/);
  assert.doesNotMatch(result.stdout, /Surefire is going to kill/);
  assert.doesNotMatch(result.stdout, /duplicate xml body/);
});

test("extract script prefers checkstyle and surefire reports over runner worker json", () => {
  assert.match(EXTRACT, /checkstyle-result\.xml/);
  assert.match(EXTRACT, /surefire-reports/);
  assert.match(EXTRACT, /Не удалось найти причину в checkstyle/);
  assert.match(EXTRACT, /plan_outcome/);
  assert.match(EXTRACT, /collect_tests/);
});
test("shell scripts have valid Bash syntax", () => {
  const { spawnSync } = require("node:child_process");
  const bash = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "/bin/bash";
  for (const script of [CHECK, INSTALL, REGISTER, RUN, STEP, STOP, STOP_IF_IDLE, PRUNE, EXTRACT]) {
    const result = spawnSync(bash, ["-n"], { input: script, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  }
});

function maintenanceStub({ configured = true } = {}) {
  const calls = [];
  return {
    calls,
    async status() { calls.push("status"); return { supported: true, configured }; },
    async compact() { calls.push("compact"); return { message: "Диск ext4.vhdx сжат." }; },
  };
}
test("maintenance compacts after a completed job and then restarts the runner", async () => {
  const children = [];
  let nonReadyChecks = 0;
  const maintenance = maintenanceStub();
  const runner = new CiRunner({
    platform: "win32",
    diskMaintenance: maintenance,
    run: async spec => {
      if (spec.args.includes(CHECK)) return ready;
      if (spec.args.includes(STOP_IF_IDLE)) return { code: 0, output: "" };
      if (spec.args.includes(PRUNE)) return { code: 0, output: "Total reclaimed space: 12.5GB" };
      return { code: 0, output: "" };
    },
    spawnProcess: () => { const child = fakeChild(); children.push(child); return child; },
  });
  await runner.start(input);
  children[0].stdout.write("Listening for Jobs\n");
  children[0].stdout.write("Running job: push-image\n");
  assert.equal(runner.state.busy, true);
  children[0].stdout.write("Job push-image completed with result: Succeeded\n");
  // The completion boundary schedules maintenance; give the microtasks a tick to run.
  for (let i = 0; i < 20 && runner.state.phase !== "maintenance"; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(runner.state.phase, "maintenance");
  // STOP_IF_IDLE returned 0, and the harness now waits for the launcher to close.
  children[0].emit("close", 0);
  for (let i = 0; i < 20 && !maintenance.calls.includes("compact"); i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.deepEqual(maintenance.calls, ["status", "compact"]);
  // After compacting, a fresh runner is spawned again.
  for (let i = 0; i < 20 && children.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(children.length, 2);
});

test("maintenance defers when a new job arrived during the pause and never compacts", async () => {
  const maintenance = maintenanceStub();
  const children = [];
  const runner = new CiRunner({
    platform: "win32",
    diskMaintenance: maintenance,
    run: async spec => {
      if (spec.args.includes(CHECK)) return ready;
      if (spec.args.includes(STOP_IF_IDLE)) return { code: 72, output: "" };
      return { code: 0, output: "" };
    },
    spawnProcess: () => { const child = fakeChild(); children.push(child); return child; },
  });
  await runner.start(input);
  children[0].stdout.write("Listening for Jobs\n");
  children[0].stdout.write("Job pushed completed with result: Succeeded\n");
  for (let i = 0; i < 20 && runner.state.phase !== "maintenance"; i++) await new Promise(resolve => setTimeout(resolve, 2));
  // STOP_IF_IDLE reports a job just started: maintenance goes back to idle.
  for (let i = 0; i < 20 && runner.state.phase !== "idle"; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(runner.state.phase, "idle");
  assert.equal(runner.state.connected, true);
  assert.deepEqual(maintenance.calls, ["status"]);
});

test("maintenance refuses to interrupt a running job and flags a missing one-time setup", async () => {
  let busy = false;
  const maintenance = maintenanceStub({ configured: false });
  const runner = new CiRunner({ platform: "win32", diskMaintenance: maintenance, run: async () => ready, spawnProcess: () => fakeChild() });
  await runner.start(input);
  runner.update({ phase: "busy", connected: true, busy: true, job: "deploy" });
  busy = true;
  await assert.rejects(runner.clean(), /deploy.*выполняется/);
  busy = false;
  runner.update({ phase: "idle", connected: true, busy: false });
  await assert.rejects(runner.clean(), error => error.needsSetup === true && /администратора/.test(error.message));
});

test("manual cleanup reports a Docker failure and keeps a stopped runner stopped", async () => {
  const maintenance = maintenanceStub();
  const runner = new CiRunner({
    platform: "win32",
    diskMaintenance: maintenance,
    run: async spec => {
      if (spec.args.includes(STOP_IF_IDLE)) return { code: 70, output: "" };
      if (spec.args.includes(PRUNE)) return { code: 83, output: "" };
      assert.fail("A stopped runner must not restart");
    },
  });
  await assert.rejects(runner.clean(input), /BuildKit.*83/);
  assert.deepEqual(maintenance.calls, ["status"]);
  assert.equal(runner.state.phase, "stopped");
  assert.match(runner.state.diskMaintenanceMessage, /BuildKit.*83/);
});
