const NAME = "Worker Processor";
const ARGS = ["--background"];
const MAC_STATUS = {
  enabled: true,
  "requires-approval": false,
  "not-registered": false,
  "not-found": false,
};

function createLoginController(app, options = {}) {
  const platform = options.platform || process.platform;
  const executable = options.executable || process.execPath;
  const name = options.name || NAME;
  function macState() {
    const native = app.getLoginItemSettings();
    // macOS reports the registration in System Settings; approval still belongs
    // to the user there, so the switch must not pretend it is already active.
    return {
      supported: true,
      registered: native.status !== "not-registered" && native.status !== "not-found",
      enabled: MAC_STATUS[native.status] ?? !!native.openAtLogin,
      approvalRequired: native.status === "requires-approval",
    };
  }
  function state(path = executable) {
    if (platform === "darwin") {
      if (!app.isPackaged) return { supported: false, enabled: false, registered: false };
      return macState();
    }
    const supported = platform === "win32" && app.isPackaged;
    if (!supported)
      return { supported: false, enabled: false, registered: false };
    const native = app.getLoginItemSettings({ path, args: ARGS });
    // Electron 45 may report empty args/openAtLogin=false for paths containing spaces.
    // The named launch item and Windows startup approval are reliable; registration writes the fixed background flag.
    const own = native.launchItems?.find((item) => item.name === name);
    return {
      supported: true,
      registered: !!own,
      enabled: !!own?.enabled && !!native.executableWillLaunchAtLogin,
    };
  }
  function set(enabled) {
    if (typeof enabled !== "boolean")
      throw Error("Некорректная настройка автозапуска.");
    if (!app.isPackaged || (platform !== "win32" && platform !== "darwin"))
      throw Error("Автозапуск доступен в собранном приложении Windows или macOS.");
    if (platform === "darwin") {
      app.setLoginItemSettings({ openAtLogin: enabled });
      const actual = macState();
      if (actual.enabled !== enabled)
        throw Error("macOS добавила Worker в объекты входа, но запуск ещё не разрешён. Разрешите его в «Системные настройки» → «Основные» → «Объекты входа».");
      return actual;
    }
    app.setLoginItemSettings({
      name,
      path: executable,
      args: ARGS,
      openAtLogin: enabled,
      ...(enabled ? { enabled: true } : {}),
    });
    const actual = state();
    if (actual.enabled !== enabled || (!enabled && actual.registered))
      throw Error(
        "Windows не применила настройку автозапуска. Проверьте раздел «Автозагрузка» в Windows.",
      );
    return actual;
  }
  function restore(previousExecutable) {
    const current = state();
    if (!current.supported || current.enabled || !previousExecutable ||
        previousExecutable.toLowerCase() === executable.toLowerCase()) return current;
    // Preserve an approved registration across release folders; respect Windows opt-out.
    const previous = state(previousExecutable);
    return previous.enabled ? set(true) : current;
  }
  return { state, set, restore };
}
module.exports = { createLoginController, NAME, ARGS };
