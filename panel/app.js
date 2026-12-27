const state = {
  csrf: "",
  role: "",
  manageSites: false,
  devices: [],
  sites: [],
  models: [],
  modelActionKey: "",
};
const views = {
  overview: ["Обзор", "Состояние обработки и подключённых устройств"],
  queue: ["Очередь заданий", "Последние задания выбранного сайта"],
  devices: [
    "Устройства",
    "Подключение и управление обработчиками Mac и Windows",
  ],
  sites: ["Сайты", "Источники заданий для обработки медиа"],
  errors: ["Ошибки", "Журнал front, back и Worker. Журнал действий — отдельно"],
  models: ["Модели", "Доступные модели для обработки медиа"],
  accounts: ["Аккаунты", "Доступ к панели и роли пользователей"],
  audit: ["Журнал", "Последние действия в диспетчере"],
  updates: ["Обновления", "Версии и установка обновлений Worker"],
  ops: ["Обслуживание", "Снимки данных и подготовка к обновлению"],
};
const SITE_OPERATION_FIELDS = [
  ["transcode", "media.transcode"],
  ["transcribe", "media.transcribe"],
  ["subtitles", "media.subtitles"],
  ["generate", "media.generate"],
  ["diagnostics", "diagnostics.collect"],
  ["socialPublish", "social.publish.video"],
];
async function api(path, opts = {}) {
  const { mutate, ...options } = opts;
  const headers = { ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  if (mutate) headers["X-CSRF-Token"] = state.csrf;
  try {
    return await request(path, { ...options, headers });
  } catch (error) {
    if (error.status === 401) location.replace("/panel/login/");
    throw error;
  }
}
function report(error) {
  $("globalError").textContent = humanError(error);
  $("globalError").hidden = false;
}
// A failure belongs next to the control that caused it. The banner at the top
// of the page is for the ones with no control to stand beside.
function reportTo(id, error) {
  message(id, humanError(error));
}
function message(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}
function on(id, event, fn) {
  $(id).addEventListener(event, async (e) => {
    if (event === "submit") e.preventDefault();
    const control =
      event === "submit"
        ? e.target.querySelector('button[type="submit"],button:not([type])')
        : e.currentTarget;
    $("globalError").hidden = true;
    $("feedback").hidden = true;
    if (control) control.disabled = true;
    try {
      await fn(e);
    } catch (error) {
      report(error);
    } finally {
      if (control) control.disabled = false;
      if (state.ops) {
        $("opsMaintenanceOn").hidden = !!state.ops.maintenance;
        $("opsMaintenanceOn").disabled = !!state.ops.maintenance;
        $("opsMaintenanceOff").hidden = !state.ops.maintenance;
        $("opsMaintenanceOff").disabled = !state.ops.maintenance;
        $("opsPrepare").disabled = ["waiting", "ready"].includes(state.ops.updatePreparation);
      }
      if (updateStatus) showUpdateStatus(updateStatus);
      if (certificateStatus) showPublicCertificate(certificateStatus);
    }
  });
}
const mobileNav = matchMedia("(max-width:850px)");
function syncSidebar() {
  $("sidebar").inert =
    mobileNav.matches && !document.body.classList.contains("nav-open");
}
function closeMenu() {
  document.body.classList.remove("nav-open");
  $("menuToggle").setAttribute("aria-expanded", "false");
  syncSidebar();
}
mobileNav.addEventListener("change", closeMenu);
function selectTab(tab) {
  if (
    !views[tab] ||
    (["accounts", "audit", "ops", "updates", "errors"].includes(tab) &&
      state.role !== "OWNER")
  )
    tab = "overview";
  document
    .querySelectorAll("[data-panel]")
    .forEach((p) => (p.hidden = p.dataset.panel !== tab));
  document
    .querySelectorAll("[data-tab]")
    .forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.tab === tab)),
    );
  [$("pageTitle").textContent, $("pageSubtitle").textContent] = views[tab];
  document.title = views[tab][0] + " · Worker";
  closeMenu();
  if (tab === "audit" && state.role === "OWNER" && overviewReady) void loadAudit();
  if (tab === "errors" && state.role === "OWNER" && overviewReady) void loadErrors();
  if (tab === "updates") void loadPublicCertificate();
  if (tab === "ops" && overviewReady) void refreshOpsPreparation();
  if (tab === "overview" && overviewReady) void refreshOverview();
}
$("nav").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (b) {
    location.hash = b.dataset.tab;
    selectTab(b.dataset.tab);
  }
});
document.querySelectorAll("[data-go]").forEach((b) =>
  b.addEventListener("click", () => {
    location.hash = b.dataset.go;
    selectTab(b.dataset.go);
  }),
);
window.addEventListener("hashchange", () => selectTab(location.hash.slice(1)));
$("menuToggle").addEventListener("click", () => {
  const open = document.body.classList.toggle("nav-open");
  $("menuToggle").setAttribute("aria-expanded", String(open));
  syncSidebar();
  if (open) $("nav").querySelector('button[aria-pressed="true"]').focus();
});
$("overlay").addEventListener("click", closeMenu);
document.addEventListener("keydown", (e) => {
  if (!mobileNav.matches || !document.body.classList.contains("nav-open"))
    return;
  if (e.key === "Escape") {
    closeMenu();
    $("menuToggle").focus();
  }
  if (e.key === "Tab") {
    const controls = Array.from(
      $("sidebar").querySelectorAll("a,button,select"),
    ).filter((n) => !n.hidden && n.getClientRects().length);
    const first = controls[0],
      last = controls[controls.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
});
function options(id, items, label, placeholder) {
  const select = $(id),
    previous = select.value;
  select.replaceChildren();
  if (!items.length) select.append(new Option(placeholder, ""));
  items.forEach((item) => select.append(new Option(label(item), item.id)));
  if (items.some((item) => item.id === previous)) select.value = previous;
  select.disabled = !items.length;
}
function renderModelSelection() {
  const select = $("modelDeviceSelect"), previous = select.value;
  select.replaceChildren(new Option("Выберите устройство", ""));
  state.devices.forEach(d => select.append(new Option(d.name + (d.online ? " · в сети" : " · не в сети"), d.id)));
  select.value = state.devices.some(d => d.id === previous) ? previous : state.devices.length === 1 ? state.devices[0].id : "";
  renderModelResources();
  renderModels("catalog", state.models);
}
function renderModelResources() {
  const d = state.devices.find(d => d.id === $("modelDeviceSelect").value);
  const env = ModelCompatibility.environment(d?.usage, d?.online);
  details("modelDeviceResources", d ? [
    ["Устройство", d.name + (d.online ? " · в сети" : " · не в сети")],
    ["Система", [env?.os || d.os, env?.architecture || d.architecture].filter(Boolean).join(" · ") || "Неизвестна"],
    ["Видеокарта", env?.gpuName || "Не определена"],
    ["Ускорение GPU", ({ cuda: "NVIDIA · CUDA, движок проверяется отдельно", metal: "Apple · Metal", unknown: "Не проверено" })[env?.accelerator] || "Не проверено"],
    ["RAM", memoryRatio(env?.memoryBytes, env?.freeMemoryBytes)],
    ["VRAM", env?.accelerator === "metal" ? "Общая с RAM" : memoryRatio(env?.vramTotalBytes, env?.freeVramBytes)],
    ["Свободно на диске", byteSize(env?.freeDiskBytes)],
  ] : []);
}
on("modelDeviceSelect", "change", () => { renderModelResources(); renderModels("catalog", state.models); });
async function reload() {
  const [sites, devices, models] = await Promise.all([
    api("/api/v2/admin/sites"),
    api("/api/v2/admin/devices"),
    api("/api/v2/admin/models"),
  ]);
  state.sites = sites.items;
  state.devices = devices.items;
  state.models = models.models;
  state.placements = models.placements || [];
  options("jobSite", state.sites, (s) => s.name, "Нет доступных сайтов");
  errorsFillSites();
  options("overviewSite", state.sites, (s) => s.name, "Нет доступных сайтов");
  $("overviewSite").value = $("jobSite").value;
  options(
    "deviceSelect",
    state.devices,
    (d) => d.name + (d.online ? " · в сети" : " · не в сети"),
    "Нет устройств",
  );
  $("stat-siteCount").textContent = state.sites.length;
  $("stat-online").textContent = state.devices.filter((d) => d.online).length;
  renderDevices("overviewDevices", state.devices);
  renderDevices("deviceList", state.devices);
  renderModelSelection();
  if (state.sites.length)
    table(
      "sites",
      ["Сайт", "Состояние", "Операции", "Вес", "Настройки"],
      state.sites.map((s) => [
        titleCell(s.name, s.id, "globe"),
        badge(s.enabled ? "Включён" : "Отключён", s.enabled ? "good" : ""),
        s.operations.map((o) => operations[o] || o).join(", "),
        s.weight,
        siteSettingsButton(s),
      ]),
    );
  else
    empty(
      "sites",
      "Сайтов пока нет",
      "Добавьте сайт, который будет отправлять задания.",
      "globe",
    );
  if (state.role === "OWNER") {
    const [accounts, ops, diagnostics] = await Promise.all([
      api("/api/v2/admin/accounts"),
      api("/api/v2/admin/ops"),
      api("/api/v2/admin/diagnostics/status").catch(() => null),
    ]);
    table(
      "accounts",
      ["Аккаунт", "Роль", "Состояние", "Управление сайтами"],
      accounts.items.map((a) => [
        titleCell(a.login, null, "user"),
        a.role === "OWNER" ? "Владелец" : "Оператор",
        badge(a.enabled ? "Активен" : "Отключён", a.enabled ? "good" : ""),
        a.manageSites ? "Разрешено" : "Нет",
      ]),
    );
    const participant = $("auditPrincipal"), previousParticipant = participant.value;
    participant.replaceChildren(new Option("Все участники", ""));
    [...state.sites, ...state.devices, ...accounts.items].forEach(item => participant.append(new Option(item.name || item.login || item.id, item.id)));
    participant.value = previousParticipant;
    await loadAudit();
    await errorsLoadSettings();
    if (!document.querySelector('[data-panel="errors"]').hidden) await loadErrors();
    renderOps(ops, diagnostics);
    await loadUpdateStatus();
  }
  await Promise.all([loadJobs(), loadDevice()]);
}
let jobsVersion = 0,
  deviceVersion = 0;
async function loadJobs() {
  const version = ++jobsVersion,
    id = $("jobSite").value;
  $("cancelAll").disabled = !id;
  const page = id
    ? await api("/api/v2/admin/jobs?siteId=" + encodeURIComponent(id) + "&order=desc&limit=10")
    : { jobs: [] };
  if (version !== jobsVersion) return;
  renderJobs("jobs", page.jobs, !!id);
  renderJobs("overviewJobs", page.jobs, !!id);
}
async function loadDevice() {
  const version = ++deviceVersion,
    id = $("deviceSelect").value;
  $("deviceControls").hidden = !id;
  $("deleteDevice").hidden = !id || state.role !== "OWNER";
  $("selectedDeviceTitle").textContent = "Управление устройством";
  $("selectedDeviceHint").textContent = id
    ? ""
    : "Добавьте устройство, чтобы настроить подключение.";
  message("issued", "");
  message("commandOut", "");
  if (!id) {
    $("devicePriorityForm").hidden = true;
    $("deviceDetail").replaceChildren();
    return;
  }
  const d = state.devices.find((d) => d.id === id);
  $("devicePriorityForm").hidden = false;
  $("devicePriority").value = d.priority > 0 ? "100" : "0";
  message("devicePriorityOut", "");
  $("selectedDeviceTitle").textContent = "Устройство: " + d.name;
  $("selectedDeviceHint").textContent = "ID: " + d.id;
  $("deviceConnectionTitle").textContent = "Подключение: " + d.name;
  $("deviceSettingsTitle").textContent = "Настройки: " + d.name;
  $("tokenRecipient").textContent =
    "Токен для устройства «" + d.name + "» (" + d.id + ")";
  $("issueDeviceToken").textContent = "Выдать токен для «" + d.name + "»";
  $("issueDeviceToken").hidden = state.role !== "OWNER";
  details("deviceDetail", [
    ["Название", d.name],
    ["Подключение", d.online ? "В сети" : "Не в сети"],
    ["Последняя связь", date(d.lastSeenAt)],
  ]);
  const settings = await api("/api/v2/admin/devices/" + id + "/settings");
  if (version !== deviceVersion) return;
  details("settings", [
    [
      "Система",
      [settings.os, settings.architecture].filter(Boolean).join(" ") ||
        "Ещё не подключалось",
    ],
    [
      "Настройки",
      settings.desired
        ? JSON.stringify(settings.desired) === JSON.stringify(settings.reported)
          ? "Подтверждены устройством"
          : "Ожидают подтверждения"
        : "Ещё не отправлялись",
    ],
  ]);
  const form = $("configureForm");
  form.reset();
  const values = settings.desired || settings.reported;
  if (values)
    Object.entries(values).forEach(([key, value]) => {
      const input = form.elements.namedItem(key);
      if (input) {
        if (input.type === "checkbox") input.checked = !!value;
        else input.value = value;
      }
    });
}
on("reloadAll", "click", reload);
on("reloadJobs", "click", loadJobs);
on("jobSite", "change", async () => {
  $("overviewSite").value = $("jobSite").value;
  await loadJobs();
});
on("overviewSite", "change", async () => {
  $("jobSite").value = $("overviewSite").value;
  await loadJobs();
});
on("deviceSelect", "change", loadDevice);
on("logout", "click", async () => {
  await api("/api/v2/admin/session", { method: "DELETE", mutate: true });
  location.replace("/panel/login/");
});
on("cancelAll", "click", async () => {
  const id = $("jobSite").value;
  if (!id || !confirm("Отменить все задания выбранного сайта?")) return;
  const result = await api("/api/v2/admin/sites/" + id + "/cancel-all", {
    method: "POST",
    mutate: true,
    body: JSON.stringify({
      protocolVersion: "2.0",
      requestId: crypto.randomUUID(),
      reason: "panel",
    }),
  });
  await loadJobs();
  message("feedback", "Отмена запрошена. Заданий: " + result.cancelled + ".");
});
on("siteForm", "submit", async (e) => {
  const fd = new FormData(e.target),
    ops = SITE_OPERATION_FIELDS.filter(([name]) => fd.get(name)).map(([, code]) => code);
  await api("/api/v2/admin/sites", {
    method: "POST",
    mutate: true,
    body: JSON.stringify({
      name: fd.get("name"),
      enabled: true,
      weight: Number(fd.get("weight")),
      operations: ops,
    }),
  });
  e.target.reset();
  await reload();
  $("siteCreateForm").hidden = true;
  message("feedback", "Сайт добавлен.");
});
on("deviceForm", "submit", async (e) => {
  const name = new FormData(e.target).get("name");
  const d = await api("/api/v2/admin/devices", {
    method: "POST",
    mutate: true,
    body: JSON.stringify({ name, enabled: true }),
  });
  e.target.reset();
  await reload();
  $("deviceSelect").value = d.id;
  await loadDevice();
  message(
    "feedback",
    "Устройство добавлено. Выдайте токен для подключения обработчика.",
  );
});
on("issueDeviceToken", "click", () =>
  deviceAction(async (device) => {
    const id = device.id;
    const issued = await api("/api/v2/admin/devices/" + id + "/tokens", {
      method: "POST",
      mutate: true,
      body: JSON.stringify({ requestId: crypto.randomUUID() }),
    });
    $("issued").replaceChildren(
      node("strong", "Токен устройства «" + device.name + "»"),
      node(
        "p",
        "ID: " + device.id + ". Сохраните токен — он показывается один раз.",
        "caption",
      ),
      tokenCode(issued.token),
    );
    $("issued").hidden = false;
  }),
);

async function deviceAction(callback) {
  if (state.deviceActionId) return;
  const device = state.devices.find((d) => d.id === $("deviceSelect").value);
  if (!device) return;
  state.deviceActionId = device.id;
  const controls = [
    $("deviceSelect"),
    $("deleteDevice"),
    $("issueDeviceToken"),
    $("devicePriority"),
    $("saveDevicePriority"),
    $("reloadAll"),
    ...document.querySelectorAll("[data-device-select]"),
  ];
  controls.forEach((control) => (control.disabled = true));
  try {
    await callback(device);
  } finally {
    state.deviceActionId = null;
    [...controls, ...document.querySelectorAll("[data-device-select]")].forEach(
      (control) => (control.disabled = false),
    );
    $("deviceSelect").disabled = !state.devices.length;
  }
}
function selectDevice(id) {
  if (state.deviceActionId) return;
  $("deviceSelect").value = id;
  loadDevice()
    .then(() =>
      $("selectedDeviceTitle").scrollIntoView({
        behavior: "smooth",
        block: "center",
      }),
    )
    .catch(report);
}
on("devicePriorityForm", "submit", (event) => {
  event.preventDefault();
  return deviceAction(async (device) => {
    message("devicePriorityOut", "");
    const priority = Number($("devicePriority").value);
    await api("/api/v2/admin/devices/" + device.id, {
      method: "PUT", mutate: true,
      headers: { "If-Match": JSON.stringify(String(device.revision)) },
      body: JSON.stringify({name: device.name, enabled: device.enabled, priority}),
    });
    await reload();
    message("devicePriorityOut", "Роль сохранена. Она применяется к новым заданиям.");
  });
});
on("deleteDevice", "click", () =>
  deviceAction(async (device) => {
    if (
      !confirm(
        "Удалить устройство «" +
          device.name +
          "»?\nID: " +
          device.id +
          "\nЕго токены перестанут работать. История заданий сохранится.",
      )
    )
      return;
    await api("/api/v2/admin/devices/" + device.id, {
      method: "DELETE",
      mutate: true,
      headers: { "If-Match": JSON.stringify(String(device.revision)) },
    });
    await reload();
    message("feedback", "Устройство «" + device.name + "» удалено.");
  }),
);

async function sendCommand(body) {
  const id = $("deviceSelect").value;
  if (!id) return;
  await api("/api/v2/admin/devices/" + id + "/commands", {
    method: "POST",
    mutate: true,
    body: JSON.stringify({ requestId: crypto.randomUUID(), ...body }),
  });
  message(
    "commandOut",
    "Команда отправлена устройству. Применение зависит от его подключения.",
  );
}
// The catalog belongs to the fleet; installation requests target the selected worker.
async function reloadCatalog() {
  const models = await api("/api/v2/admin/models");
  state.models = models.models;
  state.placements = models.placements || [];
  renderModelSelection();
}
async function removeCatalogModel(model) {
  if (state.modelActionKey) return;
  if (!confirm("Убрать «" + model.id + "» из каталога?")) return;
  state.modelActionKey = model.id + "@" + model.revision;
  renderModelSelection();
  try {
    await api(
      "/api/v2/admin/models/" +
        encodeURIComponent(model.id) +
        "/" +
        encodeURIComponent(model.revision),
      { method: "DELETE", mutate: true },
    );
    message("modelOut", "«" + model.id + "» убрана из каталога.");
  } catch (error) {
    reportTo("modelOut", error);
  } finally {
    state.modelActionKey = "";
  }
  await reloadCatalog();
}
// Choosing weights means picking from what the repository actually holds, so
// the list is read from huggingface.co instead of typed from memory.
// Nothing has been read yet, so the field offers nothing. Anything stale in it
// would belong to a repository the form no longer describes.
function clearRepositoryFiles(hint) {
  const select = $("catalogFile");
  select.replaceChildren(new Option("", ""));
  select.disabled = false;
  $("catalogFileHint").textContent = hint;
}
async function loadRepositoryFiles() {
  const form = $("catalogForm").elements;
  const repository = form.repository.value.trim();
  if (!repository) {
    clearRepositoryFiles("Сначала укажите репозиторий.");
    message("modelOut", "Укажите репозиторий — без него читать нечего.");
    return;
  }
  const select = $("catalogFile");
  clearRepositoryFiles("Читаем репозиторий…");
  select.disabled = true;
  let found;
  try {
    found = await api(
      "/api/v2/admin/model-files?repository=" +
        encodeURIComponent(repository) +
        "&revision=" +
        encodeURIComponent(form.revision.value.trim()),
    );
  } catch (error) {
    clearRepositoryFiles("Файлы репозитория не прочитаны.");
    reportTo("modelOut", error);
    return;
  }
  select.disabled = false;
  select.replaceChildren(new Option("", ""));
  found.files.forEach((f) =>
    select.append(new Option(f.path + " — " + byteSize(f.bytes), f.path)),
  );
  if (!found.files.length) {
    $("catalogFileHint").textContent =
      "В репозитории нет файлов, пригодных для каталога.";
  } else {
    $("catalogFileHint").textContent =
      "Выберите, какой файл скачивать на устройство. Версия: " +
      found.revision +
      ".";
  }
  if (catalogPurpose() === "TRANSLATION") {
    message(
      "modelOut",
      found.translationReady
        ? "Репозиторий содержит все файлы модели перевода."
        : "В репозитории нет полного набора файлов перевода — добавить не получится.",
    );
  }
}
// A different repository or version makes the list meaningless, so it goes.
["repository", "revision"].forEach((name) =>
  $("catalogForm").elements[name].addEventListener("input", () =>
    clearRepositoryFiles("Нажмите «Показать файлы репозитория»."),
  ),
);
on("catalogFiles", "click", loadRepositoryFiles);
function catalogPurpose() {
  return $("catalogForm").elements.purpose.value;
}
// Recognition takes one weights file; translation uses the fixed
// transformers.js layout and needs the language pair instead.
function syncCatalogForm() {
  const translation = catalogPurpose() === "TRANSLATION";
  $("catalogFileField").hidden = translation;
  $("catalogPairFields").hidden = !translation;
}
$("catalogPurpose").addEventListener("change", syncCatalogForm);
syncCatalogForm();
on("catalogForm", "submit", async (e) => {
  const fd = new FormData(e.target);
  const body = {
    id: String(fd.get("id") || "").trim(),
    repository: String(fd.get("repository") || "").trim(),
    revision: String(fd.get("revision") || "").trim(),
    purpose: String(fd.get("purpose") || ""),
    operations: fd.getAll("operations").map(String),
  };
  if (body.purpose === "TRANSLATION") {
    body.source = String(fd.get("source") || "").trim();
    body.target = String(fd.get("target") || "").trim();
  } else body.file = String(fd.get("file") || "").trim();
  if (!body.revision) delete body.revision;
  let added;
  try {
    added = await api("/api/v2/admin/models", {
      method: "POST",
      mutate: true,
      body: JSON.stringify(body),
    });
  } catch (error) {
    reportTo("modelOut", error);
    return;
  }
  message(
    "modelOut",
    "«" +
      added.model.id +
      "» добавлена: " +
      Math.round(added.model.downloadBytes / 1024 ** 2) +
      " МБ, хеш проверен по данным huggingface.co.",
  );
  e.target.reset();
  syncCatalogForm();
  clearRepositoryFiles("Нажмите «Показать файлы репозитория».");
  await reloadCatalog();
});
on("configureForm", "submit", async (e) => {
  const fd = new FormData(e.target),
    settings = {
      paused: !!fd.get("paused"),
    };
  for (const key of [
    "maxParallel",
    "cpuThresholdPercent",
    "memoryThresholdPercent",
    "diskThresholdPercent",
    "vramThresholdPercent",
  ])
    settings[key] = Number(fd.get(key));
  await sendCommand({ type: "CONFIGURE", settings });
});
function toggleAccountCreate(open) {
  $("accountCreateForm").hidden = !open;
  $("showAccountCreate").setAttribute("aria-expanded", String(open));
  if (open) $("accountForm").elements.login.focus();
  else { $("accountForm").reset(); $("showAccountCreate").focus(); }
}
on("showAccountCreate", "click", () => toggleAccountCreate($("accountCreateForm").hidden));
on("cancelAccountCreate", "click", () => toggleAccountCreate(false));
on("accountForm", "submit", async (e) => {
  const fd = new FormData(e.target);
  await api("/api/v2/admin/accounts", {
    method: "POST",
    mutate: true,
    body: JSON.stringify({
      login: fd.get("login"),
      password: fd.get("password"),
      role: fd.get("role"),
      enabled: true,
      manageSites: !!fd.get("manageSites"),
    }),
  });
  e.target.reset();
  await reload();
  toggleAccountCreate(false);
  message("feedback", "Аккаунт добавлен.");
});
async function opsAction(method, path, body, success) {
  await api(path, { method, mutate: true, body: JSON.stringify(body || {}) });
  const [ops, diagnostics] = await Promise.all([
    api("/api/v2/admin/ops"),
    api("/api/v2/admin/diagnostics/status").catch(() => null),
  ]);
  renderOps(ops, diagnostics);
  message("opsOut", success || "Состояние обновлено.");
}
async function opsIssue(method, path, body, success) {
  await api(path, { method, mutate: true, body: JSON.stringify(body || {}) });
  const [ops, diagnostics] = await Promise.all([
    api("/api/v2/admin/ops"),
    api("/api/v2/admin/diagnostics/status").catch(() => null),
  ]);
  renderOps(ops, diagnostics);
  message("opsIssueOut", success);
}
on("opsMaintenanceOn", "click", () =>
  opsIssue("PUT", "/api/v2/admin/ops", { maintenance: true }, "Выдача приостановлена. Новые задания остаются в очереди."),
);
on("opsMaintenanceOff", "click", () =>
  opsIssue("PUT", "/api/v2/admin/ops", { maintenance: false }, "Выдача возобновлена. Задания передаются устройствам."),
);
on("opsBackup", "click", () => opsAction("POST", "/api/v2/admin/backup", {}, "Резервная копия базы сохранена на сервере."));
on("opsPrepare", "click", () =>
  opsAction("POST", "/api/v2/admin/update-prepare", {}, "Подготовка запрошена."),
);
let refreshingOpsPreparation = false;
async function refreshOpsPreparation() {
  if (refreshingOpsPreparation || document.hidden || state.role !== "OWNER" ||
      document.querySelector('[data-panel="ops"]').hidden) return;
  refreshingOpsPreparation = true;
  try {
    const ops = await api("/api/v2/admin/ops");
    renderOps(ops, state.opsDiagnostics);
  } catch (error) {
    reportTo("opsOut", error);
  } finally {
    refreshingOpsPreparation = false;
  }
}
setInterval(() => {
  if (state.ops?.updatePreparation === "waiting") void refreshOpsPreparation();
}, 2000);
async function init() {
  try {
    const session = await api("/api/v2/admin/session");
    state.csrf = session.csrfToken;
    state.role = session.role;
    state.manageSites = session.manageSites;
    ["accounts", "audit", "ops", "updates", "errors"].forEach(
      (tab) => ($(tab + "Tab").hidden = state.role !== "OWNER"),
    );
    $("siteCreate").hidden = state.role !== "OWNER" && !state.manageSites;
    // Only an owner may change the catalog, so an operator is not shown a form
    // the dispatcher would refuse.
    $("catalogCard").hidden = state.role !== "OWNER";
    $("roleLabel").textContent =
      state.role === "OWNER" ? "Владелец" : "Оператор";
    $("loading").hidden = true;
    $("app").hidden = false;
    selectTab(location.hash.slice(1));
    await reload();
    overviewReady = true;
    markOverviewUpdated();
  } catch (error) {
    if (error.status === 401) return;
    if ($("app").hidden) {
      $("loading").textContent = "Не удалось загрузить панель. ";
      const retry = node("button", "Повторить", "button");
      retry.addEventListener("click", init);
      $("loading").append(retry);
    } else report(error);
  }
}
let updateStatus = null;
const updateBusyPhases = ["checking", "downloading", "waiting", "installing"];
function showUpdateStatus(data) {
  updateStatus = data;
  const busy = updateBusyPhases.includes(data.phase);
  details("updateVersions", [
    [
      "Установленная версия",
      (data.currentVersion || "—").replace("worker-v", ""),
    ],
    ["Доступная версия", (data.latestVersion || "—").replace("worker-v", "")],
  ]);
  message("updateMessage", data.message || "Служба обновления не установлена");
  $("checkUpdate").disabled = !data.enabled || busy;
  $("installUpdate").disabled = !data.enabled || busy || !data.available;
  if (busy) $("opsMaintenanceOff").disabled = true;
}
async function loadUpdateStatus() {
  if (state.role !== "OWNER") return;
  try {
    showUpdateStatus(await api("/api/v2/admin/updates"));
  } catch (error) {
    if (error.status === 401) return;
    message(
      "updateMessage",
      updateBusyPhases.includes(updateStatus?.phase)
        ? "Перезапускаем диспетчер. Страница подключится автоматически…"
        : "Служба обновления недоступна. Повторите проверку позже.",
    );
  }
}
on("checkUpdate", "click", async () => {
  showUpdateStatus(
    await api("/api/v2/admin/updates/check", {
      method: "POST",
      mutate: true,
      body: "{}",
    }),
  );
});
on("installUpdate", "click", async () => {
  const version = updateStatus?.latestVersion;
  if (
    !version ||
    !updateStatus.available ||
    !confirm(
      "Установить Worker " +
        version.replace("worker-v", "") +
        "? Активные задания завершатся перед перезапуском.",
    )
  )
    return;
  showUpdateStatus(
    await api("/api/v2/admin/updates/install", {
      method: "POST",
      mutate: true,
      body: JSON.stringify({ version }),
    }),
  );
});
setInterval(() => {
  if (
    state.role === "OWNER" &&
    (!document.querySelector('[data-panel="updates"]').hidden ||
      updateBusyPhases.includes(updateStatus?.phase))
  ) {
    const before = updateStatus?.phase;
    loadUpdateStatus().then(() => {
      if (
        updateBusyPhases.includes(before) &&
        ["completed", "rolled_back"].includes(updateStatus?.phase)
      ) {
        // Load the assets from the newly started container, including any interface changes.
        location.reload();
      }
    });
  }
}, 3000);

let overviewReady = false;
let overviewRefreshing = false;
function markOverviewUpdated() {
  $("overviewRefresh").textContent = "Обновлено в " + new Date().toLocaleTimeString("ru-RU");
  $("overviewRefresh").classList.remove("danger");
}
async function refreshOverview() {
  if (!overviewReady || overviewRefreshing || document.hidden || document.querySelector('[data-panel="overview"]').hidden) return;
  overviewRefreshing = true;
  const siteId = $("overviewSite").value;
  try {
    const [sites, devices, jobs, ops] = await Promise.all([
      api("/api/v2/admin/sites"),
      api("/api/v2/admin/devices"),
      siteId ? api("/api/v2/admin/jobs?siteId=" + encodeURIComponent(siteId) + "&order=desc&limit=10") : Promise.resolve({jobs:[]}),
      state.role === "OWNER" ? api("/api/v2/admin/ops") : Promise.resolve(null),
    ]);
    if (document.hidden || document.querySelector('[data-panel="overview"]').hidden || siteId !== $("overviewSite").value) return;
    $("stat-siteCount").textContent = sites.items.length;
    $("stat-online").textContent = devices.items.filter(d => d.online).length;
    renderDevices("overviewDevices", devices.items);
    renderJobs("overviewJobs", jobs.jobs, !!siteId);
    if (ops) {
      $("stat-queued").textContent = ops.queued ?? "—";
      $("stat-running").textContent = ops.running ?? "—";
    }
    markOverviewUpdated();
  } catch (error) {
    if (error.status !== 401) {
      $("overviewRefresh").textContent = "Не удалось обновить";
      $("overviewRefresh").classList.add("danger");
    }
  } finally { overviewRefreshing = false; }
}
setInterval(() => void refreshOverview(), 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshOverview(); });
window.addEventListener("focus", () => void refreshOverview());

init();

function fillSiteSettings(site) {
  state.selectedSite = site;
  $("siteSettingsTitle").textContent = "Настройки сайта «" + site.name + "»";
  $("siteSettingsId").textContent = "ID: " + site.id;
  $("siteNameInput").value = site.name;
  SITE_OPERATION_FIELDS.forEach(([name, code]) => {
    $("siteOpsForm").elements[name].checked = (site.operations || []).includes(code);
  });
  $("siteIssued").hidden = true;
  message("siteOpsOut", "");
  message("siteDiagnosticsOut", "");
  $("siteDiagnosticsLast").textContent = site.diagnosticsLastReceivedAt
    ? "Последнее событие: " + date(site.diagnosticsLastReceivedAt)
    : "Последнее событие: ещё не было";
  $("siteSettings").hidden = false;
}
function siteSettingsButton(site) {
  const button = node("button", null, "button quiet site-settings-button");
  button.innerHTML = icon("settings");
  button.type = "button";
  button.hidden = state.role !== "OWNER" && !state.manageSites;
  button.setAttribute("aria-label", "Настройки сайта «" + site.name + "»");
  button.title = "Настройки сайта «" + site.name + "»";
  button.onclick = () => {
    fillSiteSettings(site);
    $("siteSettings").scrollIntoView({block:"nearest"});
  };
  return button;
}
on("showSiteCreate", "click", () => {
  $("siteCreateForm").hidden = !$("siteCreateForm").hidden;
  if (!$("siteCreateForm").hidden) $("siteForm").elements.name.focus();
});
on("cancelSiteCreate", "click", () => { $("siteCreateForm").hidden = true; });
on("closeSiteSettings", "click", () => {
  $("siteSettings").hidden = true;
  $("siteIssued").hidden = true;
  message("siteOpsOut", "");
});
on("siteDiagnosticsProbe", "click", async () => {
  const site = state.selectedSite;
  if (!site) return;
  const probe = await api("/api/v2/admin/sites/" + site.id + "/diagnostics/probe", {
    method: "POST",
    mutate: true,
    body: "{}",
  });
  $("siteDiagnosticsLast").textContent = probe.lastReceivedAt
    ? "Последнее событие: " + date(probe.lastReceivedAt)
    : "Последнее событие: ещё не было";
  message(
    "siteDiagnosticsOut",
    probe.ok
      ? "Журнал доступен, сбор ошибок включён. Это проверка Worker, а не доказательство связи сайта."
      : "Сбор выключен или журнал недоступен. Media-действия и токен не меняются.",
  );
});
on("siteOpsForm", "submit", async () => {
  const site = state.selectedSite;
  if (!site || state.siteActionId) return;
  const operations = SITE_OPERATION_FIELDS.filter(([name]) => $("siteOpsForm").elements[name].checked).map(([, code]) => code);
  await api("/api/v2/admin/sites/" + site.id, {
    method: "PUT",
    mutate: true,
    headers: { "If-Match": JSON.stringify(String(site.revision)) },
    body: JSON.stringify({
      name: $("siteNameInput").value.trim(),
      enabled: site.enabled,
      weight: site.weight,
      operations,
    }),
  });
  const id = site.id;
  await reload();
  const updated = state.sites.find((item) => item.id === id);
  if (!updated) {
    $("siteSettings").hidden = true;
    state.selectedSite = null;
    return;
  }
  fillSiteSettings(updated);
  message("siteOpsOut", "Операции сохранены. Сайт сразу сможет заказывать отмеченные виды работ.");
});
async function siteAction(kind) {
  const site = state.selectedSite;
  if (!site || state.siteActionId) return;
  if (kind === "delete" && !confirm("Удалить сайт «" + site.name + "»?\nID: " + site.id + "\nТокены перестанут работать. История заданий сохранится.")) return;
  state.siteActionId = site.id;
  const controls = [...$("siteSettings").querySelectorAll("button"), ...$("sites").querySelectorAll("button")];
  controls.forEach(b => b.disabled = true);
  $("siteIssued").hidden = true;
  try {
    if (kind === "token") {
      const issued = await api("/api/v2/admin/sites/" + site.id + "/tokens", {
        method:"POST", mutate:true, body:JSON.stringify({requestId:crypto.randomUUID()})
      });
      $("siteIssued").replaceChildren(
        node("strong", "Новый токен сайта «" + site.name + "»"),
        node("p", "Вставьте его в настройки сервиса обработки на сайте. Токен показывается один раз. Ранее выданные токены продолжают работать.", "caption"),
        tokenCode(issued.token)
      );
      $("siteIssued").hidden = false;
    } else {
      await api("/api/v2/admin/sites/" + site.id, {method:"DELETE",mutate:true,headers:{"If-Match":JSON.stringify(String(site.revision))}});
      $("siteSettings").hidden = true;
      state.selectedSite = null;
      await reload();
      message("feedback", "Сайт «" + site.name + "» удалён.");
    }
  } finally { state.siteActionId = null; controls.forEach(b => b.disabled = false); }
}
on("issueSiteToken", "click", () => siteAction("token"));
on("deleteSite", "click", () => siteAction("delete"));

let certificateRequestBusy = false;
let certificateStatus = null;
function showPublicCertificate(value) {
  certificateStatus = value;
  const expires = value.expiresAt ? " Действует до " + new Date(value.expiresAt * 1000).toLocaleString("ru-RU") + "." : "";
  message("publicCertificateStatus", value.message + expires);
  $("enablePublicCertificate").disabled = !!value.busy || certificateRequestBusy;
  $("enablePublicCertificate").textContent = value.busy ? "Получаем сертификат…" : value.enabled ? "Проверить продление" : "Включить Let’s Encrypt";
  $("httpsRequirements").hidden = !!value.enabled && !value.busy;
}
async function loadPublicCertificate() {
  if (state.role !== "OWNER") return;
  try { showPublicCertificate(await api("/api/v2/admin/connection/public-certificate")); }
  catch { message("publicCertificateStatus", "Служба сертификатов недоступна. Требуется обновление службы Worker на сервере."); }
}
on("enablePublicCertificate", "click", async () => {
  if (certificateRequestBusy || !confirm("Получить сертификат Let’s Encrypt для IP сервера? Требуется доступный TCP 80. Вы принимаете условия Let’s Encrypt (https://letsencrypt.org/repository/). Windows-приложение должно быть обновлено для доверия публичным сертификатам.")) return;
  certificateRequestBusy = true;
  try { showPublicCertificate(await api("/api/v2/admin/connection/public-certificate", {method:"POST",mutate:true,body:"{}"})); }
  finally { certificateRequestBusy = false; }
});
setInterval(() => { if (!document.hidden && !document.querySelector('[data-panel="updates"]').hidden) void loadPublicCertificate(); }, 5000);

let auditCursor = "", auditNextCursor = null, auditPrevious = [], auditLoading = false, appliedAuditQuery = null;
Object.entries(auditLabels).sort((a,b)=>a[1].localeCompare(b[1],"ru")).forEach(([kind,label])=>$("auditKind").append(new Option(label,kind)));
async function loadAudit(action = "refresh") {
 if(auditLoading || state.role !== "OWNER") return;
 if(action === "reset") {auditCursor="";auditPrevious=[];auditNextCursor=null;appliedAuditQuery=null;}
 if(action === "next") {if(!auditNextCursor)return;auditPrevious.push(auditCursor);auditCursor=String(auditNextCursor);}
 if(action === "prev") {if(!auditPrevious.length)return;auditCursor=auditPrevious.pop();}
 auditLoading=true;$("auditPrev").disabled=true;$("auditNext").disabled=true;
 try{
  const query=new URLSearchParams({limit:"20"});
  if(!appliedAuditQuery) {
  for(const [id,key] of [["auditKind","kind"],["auditPrincipal","principalId"],["auditJob","jobId"]])if($(id).value.trim())query.set(key,$(id).value.trim());
  for(const [id,key] of [["auditFrom","from"],["auditTo","to"]])if($(id).value)query.set(key,new Date($(id).value).toISOString());
  if($("auditErrors").checked)query.set("errorsOnly","true");
  appliedAuditQuery=query.toString();
  }
  const requestQuery=new URLSearchParams(appliedAuditQuery);
  if(auditCursor)requestQuery.set("cursor",auditCursor);
  const page=await api("/api/v2/admin/audit?"+requestQuery);auditNextCursor=page.nextCursor;
  renderAudit(page.items);$("auditPageLabel").textContent="Страница "+(auditPrevious.length+1)+" · записей: "+page.items.length;
 }catch(error){report(error)}finally{auditLoading=false;$("auditPrev").disabled=!auditPrevious.length;$("auditNext").disabled=!auditNextCursor;}
}
$("auditFilters").addEventListener("submit",event=>{event.preventDefault();void loadAudit("reset")});
$("auditReset").onclick=()=>{$("auditFilters").reset();void loadAudit("reset")};
$("auditPrev").onclick=()=>void loadAudit("prev");$("auditNext").onclick=()=>void loadAudit("next");
