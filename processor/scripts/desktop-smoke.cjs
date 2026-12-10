// Developer acceptance harness. Fixture must refer to an isolated local dispatcher, never production.
const { _electron } = require("@playwright/test");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
async function main() {
  if (!process.env.DESKTOP_FIXTURE)
    throw Error(
      "Set DESKTOP_FIXTURE to local test JSON: url, deviceId, token, caPath.",
    );
  const fixture = JSON.parse(
    fs.readFileSync(process.env.DESKTOP_FIXTURE, "utf8"),
  );
  const url = new URL(fixture.url);
  if (
    url.protocol !== "https:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  )
    throw Error("Desktop smoke accepts localhost fixtures only.");
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "worker-desktop-smoke-"),
  );
  const profile = path.join(temporary, "profile"),
    work = path.join(temporary, "work");
  fs.mkdirSync(profile);
  fs.mkdirSync(work);
  const entry = path.join(temporary, "entry.cjs");
  fs.writeFileSync(
    entry,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});require(${JSON.stringify(path.join(root, "desktop/main.cjs"))});`,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let application;
  const checkStartup = process.env.DESKTOP_CHECK_AUTOSTART === "1";
  const startupName =
    "Worker Processor Test " + require("node:crypto").randomUUID();
  async function launch(background = false) {
    const packaged = !!process.env.DESKTOP_EXECUTABLE;
    application = await _electron.launch({
      executablePath: process.env.DESKTOP_EXECUTABLE || require("electron"),
      args: packaged
        ? [
            "--smoke",
            "--user-data-dir=" + profile,
            ...(background ? ["--background"] : []),
          ]
        : [entry, "--smoke"],
      env,
    });
    const page = await application.firstWindow();
    page.setDefaultTimeout(20000);
    await page.waitForFunction(() => !!window.processor);
    assert.equal(
      path.resolve(
        await application.evaluate(({ app }) => app.getPath("userData")),
      ),
      profile,
    );
    return page;
  }
  async function quit(page) {
    const closed = application.waitForEvent("close");
    await page
      .evaluate(() => window.processor.quit())
      .catch((error) => {
        if (!error.message.includes("closed")) throw error;
      });
    await closed;
    application = undefined;
  }
  try {
    const page = await launch(),
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    assert.equal(await page.evaluate(() => typeof require), "undefined");
    await application.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async (_window, options) => ({
          canceled: false,
          filePaths: [
            options.properties.includes("openDirectory")
              ? paths.work
              : paths.ca,
          ],
        });
      },
      { work, ca: path.resolve(fixture.caPath) },
    );
    await page.locator("#openSettings").click();
    await page.locator("#processingTab").click();
    await page.locator("#chooseDirectory").click();
    await page.locator("#connectionTab").click();
    await page.locator("[name=server]").fill("http://invalid.example");
    await page.locator("[name=deviceId]").fill(fixture.deviceId);
    await page.locator("#chooseCertificate").click();
    await page.locator("[name=token]").fill(fixture.token);
    await page.locator("#connect").click();
    await page.locator("#notice").filter({ hasText: "HTTPS" }).waitFor();
    await page.locator("[name=server]").fill(fixture.url);
    if (fixture.wrongCaPath) {
      await application.evaluate(({ dialog }, ca) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [ca],
        });
      }, path.resolve(fixture.wrongCaPath));
      await page.locator("#chooseCertificate").click();
      await page.locator("#connect").click();
      await page
        .locator("#detail")
        .filter({ hasText: "Не удалось подключиться" })
        .waitFor();
      assert.notEqual(
        await page.locator("#connection").textContent(),
        "Подключён",
      );
      await page.locator("#stop").click();
      await page.waitForFunction(
        () =>
          document.getElementById("connection").textContent === "Не запущен",
      );
      await application.evaluate(({ dialog }, ca) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [ca],
        });
      }, path.resolve(fixture.caPath));
      await page.locator("#openSettings").click();
      await page.locator("#chooseCertificate").click();
    }
    await page.locator("#connect").click();
    await page.waitForFunction(
      () => document.getElementById("connection").textContent === "Подключён",
    );
    assert.equal(await page.locator("[name=token]").inputValue(), "");
    assert(
      !fs
        .readFileSync(path.join(profile, "credential.bin"))
        .includes(Buffer.from(fixture.token)),
    );
    assert(
      !fs
        .readFileSync(path.join(profile, "config.json"), "utf8")
        .includes(fixture.token),
    );
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].close(),
    );
    assert.equal(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isVisible(),
      ),
      false,
    );
    assert.equal(
      (await page.evaluate(() => window.processor.state())).status.connected,
      true,
    );
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].show(),
    );
    await page.locator("#pause").click();
    await page.waitForFunction(
      () => document.getElementById("connection").textContent === "На паузе",
    );
    if (!process.env.DESKTOP_EXECUTABLE || process.env.DESKTOP_CHECK_SETTINGS === "1") {
      const nextWork = path.join(temporary, "next-work");
      fs.mkdirSync(nextWork);
      const applied = await page.evaluate(() => window.processor.processing({ maxParallel: 2 }));
      assert.equal(applied.maxParallel, 2);
      assert.equal((await page.evaluate(() => window.processor.state())).status.processing.maxParallel, 2);
      const queued = await page.evaluate((workDir) =>
        window.processor.processing({ maxParallel: 2, workDir }), nextWork);
      assert.equal(queued.pending, true);
      await page.locator("#configChangeStatus").filter({ hasText: "Настройки применены." }).waitFor();
      const { settings, status } = await page.evaluate(() => window.processor.state());
      assert.equal(settings.workDir, nextWork);
      assert.equal(status.connected, true);
      assert.equal(status.paused, true);
      assert.equal(fs.existsSync(path.join(profile, "pending-config.json")), false);
      const credentialPath = path.join(profile, "credential.bin");
      const credentialBefore = fs.readFileSync(credentialPath);
      const invalid = await page.evaluate(({ server, deviceId, workDir }) =>
        window.processor.save({ server, deviceId, workDir, token: "invalid-smoke-device-token" }), settings);
      assert.equal(invalid.pending, true);
      await page.locator("#configChangeStatus").filter({ hasText: "Восстановлены прежние настройки" })
        .waitFor({ timeout: 35000 });
      const restored = await page.evaluate(() => window.processor.state());
      assert.equal(restored.settings.workDir, nextWork);
      assert.equal(restored.status.connected, true);
      assert.equal(restored.status.paused, true);
      assert.deepEqual(fs.readFileSync(credentialPath), credentialBefore);
      assert.equal(await page.locator("#cancelConfig").isVisible(), false);
    }
    await page.locator("#pause").click();
    await page.locator("#stop").click();
    await page.waitForFunction(
      () => document.getElementById("connection").textContent === "Не запущен",
    );
    if (process.env.DESKTOP_SCREENSHOT)
      await page.screenshot({
        path: process.env.DESKTOP_SCREENSHOT,
        fullPage: true,
      });
    if (checkStartup) {
      assert(
        process.platform === "win32" && process.env.DESKTOP_EXECUTABLE,
        "Startup acceptance requires a packaged Windows app",
      );
      await application.evaluate(({ app }, name) => {
        const set = app.setLoginItemSettings.bind(app),
          get = app.getLoginItemSettings.bind(app);
        globalThis.__startupAcceptance = { set, get, name };
        app.setLoginItemSettings = (settings) => set({ ...settings, name });
        app.getLoginItemSettings = (options) => {
          const value = get(options);
          return {
            ...value,
            launchItems: value.launchItems
              .filter((item) => item.name === name)
              .map((item) => ({ ...item, name: "Worker Processor" })),
          };
        };
      }, startupName);
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].focus(),
      );
      await page.waitForFunction(
        () => !document.getElementById("autostart").disabled,
      );
      await page.locator("#autostart").click();
      await page.waitForFunction(() =>
        document
          .getElementById("autostartHint")
          .textContent.startsWith("Включено"),
      );
      const record = await application.evaluate(() => {
        const value = globalThis.__startupAcceptance;
        return value
          .get({ path: process.execPath, args: ["--background"] })
          .launchItems.find((item) => item.name === value.name);
      });
      assert(record?.enabled);
      const rawCommand = require("node:child_process").execFileSync(
        path.join(process.env.SystemRoot, "System32/reg.exe"),
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
          "/v",
          startupName,
        ],
        { windowsHide: true, encoding: "utf8" },
      );
      assert(/\s--background\s*$/.test(rawCommand));
      assert(!rawCommand.includes(fixture.token));
      assert(!JSON.stringify(record).includes(fixture.token));
      await page.locator("#autostart").click();
      await page.waitForFunction(() =>
        document
          .getElementById("autostartHint")
          .textContent.startsWith("Выключено"),
      );
      assert.equal(
        await application.evaluate(() => {
          const value = globalThis.__startupAcceptance;
          return value
            .get({ path: process.execPath, args: ["--background"] })
            .launchItems.some((item) => item.name === value.name);
        }),
        false,
      );
      await application.evaluate(({ app }) => {
        const value = globalThis.__startupAcceptance;
        value.set({
          name: value.name,
          path: process.execPath,
          args: ["--background"],
          openAtLogin: false,
        });
        app.setLoginItemSettings = value.set;
        app.getLoginItemSettings = value.get;
      });
    }
    assert.deepEqual(errors, []);
    await quit(page);
    const reopened = await launch(checkStartup);
    if (checkStartup)
      assert.equal(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].isVisible(),
        ),
        false,
      );
    await reopened.waitForFunction(
      () => document.querySelector("[name=server]").value.length > 0,
    );
    assert.equal(
      await reopened.locator("[name=deviceId]").inputValue(),
      fixture.deviceId,
    );
    assert.equal(await reopened.locator("[name=token]").inputValue(), "");
    if (!checkStartup) await reopened.locator("#start").click();
    await reopened.waitForFunction(
      () => document.getElementById("connection").textContent === "Подключён",
    );
    await quit(reopened);
    // A change that never reached a safe point stays on disk. After a restart the
    // app must offer to cancel it instead of applying it silently.
    const waitingWork = path.join(temporary, "waiting-work"),
      pendingPath = path.join(profile, "pending-config.json");
    fs.mkdirSync(waitingWork);
    const before = JSON.parse(
      fs.readFileSync(path.join(profile, "settings.json"), "utf8"),
    ).workDir;
    fs.writeFileSync(
      pendingPath,
      JSON.stringify({
        id: require("node:crypto").randomUUID(),
        phase: "waiting",
        files: {},
        workDir: waitingWork,
        resetDeviceSettings: false,
      }),
    );
    const waitingPage = await launch();
    const waitingErrors = [];
    waitingPage.on("pageerror", (error) => waitingErrors.push(error.message));
    await waitingPage
      .locator("#configChangeStatus")
      .filter({ hasText: "Ждём завершения операций" })
      .waitFor();
    assert.equal(
      await waitingPage.locator("#connection").textContent(),
      "Не запущен",
      "Ожидающее изменение не подключает обработчик само",
    );
    assert.equal(await waitingPage.locator("#cancelConfig").isVisible(), true);
    assert.equal(
      (await waitingPage.evaluate(() => window.processor.state())).settings
        .workDir,
      before,
      "Ожидающее изменение не подменяет рабочую папку до применения",
    );
    assert.equal(fs.existsSync(pendingPath), true, "Ожидание сохранено до перезапуска");
    await waitingPage.locator("#cancelConfig").click();
    await waitingPage
      .locator("#configChangeStatus")
      .filter({ hasText: "Изменение отменено." })
      .waitFor();
    assert.equal(fs.existsSync(pendingPath), false, "Отмена снимает ожидающее изменение");
    assert.equal(await waitingPage.locator("#cancelConfig").isVisible(), false);
    const cancelled = await waitingPage.evaluate(() => window.processor.state());
    assert.equal(cancelled.settings.workDir, before);
    await waitingPage.locator("#start").click();
    await waitingPage.waitForFunction(
      () => document.getElementById("connection").textContent === "Подключён",
    );
    assert.equal(
      (await waitingPage.evaluate(() => window.processor.state())).settings.workDir,
      before,
      "После отмены обработчик работает со старой папкой",
    );
    assert.equal(
      await waitingPage.locator("#cancelConfig").isVisible(),
      false,
      "После отмены приём заданий восстановлен",
    );
    assert.deepEqual(waitingErrors, []);
    await waitingPage.locator("#stop").click();
    await waitingPage.waitForFunction(
      () => document.getElementById("connection").textContent === "Не запущен",
    );
    await quit(waitingPage);
    console.log(
      "PASS: native app, verified WSS, encrypted token, close to background, pause/resume, stop, saved reconnect, live settings, deferred work directory, cancel of a change that survived a restart for source builds.",
    );
  } finally {
    if (application) await application.close().catch(() => {});
    if (checkStartup) {
      if (!/^Worker Processor Test [0-9a-f-]{36}$/.test(startupName))
        throw Error("Unexpected startup test key");
      const { spawnSync } = require("node:child_process");
      for (const key of [
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run",
      ]) {
        spawnSync("reg.exe", ["delete", key, "/v", startupName, "/f"], {
          windowsHide: true,
          stdio: "ignore",
        });
        const result = spawnSync("reg.exe", ["query", key, "/v", startupName], {
          windowsHide: true,
          stdio: "ignore",
        });
        if (result.status === 0)
          throw Error("Temporary startup registration was not removed");
      }
    }
    const resolved = path.resolve(temporary),
      parent = path.resolve(os.tmpdir()) + path.sep;
    if (
      !resolved.startsWith(parent) ||
      !path.basename(resolved).startsWith("worker-desktop-smoke-")
    )
      throw Error("Unexpected cleanup target");
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
