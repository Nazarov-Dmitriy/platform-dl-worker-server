// API values are inserted as text; only the bundled SVG icon set uses HTML.
function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}
async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}
function tokenCode(token) {
  const row = node("div", null, "token-row");
  const code = node("code", token, "code");
  const button = node("button", null, "button icon-only quiet token-copy");
  button.type = "button";
  button.title = "Скопировать";
  button.setAttribute("aria-label", "Скопировать токен");
  button.innerHTML = icon("copy");
  let resetTimer = 0;
  button.addEventListener("click", async () => {
    try {
      await copyText(token);
    } catch {
      return;
    }
    button.innerHTML = icon("check");
    button.title = "Скопировано";
    button.setAttribute("aria-label", "Токен скопирован");
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      button.innerHTML = icon("copy");
      button.title = "Скопировать";
      button.setAttribute("aria-label", "Скопировать токен");
    }, 1500);
  });
  row.append(code, button);
  return row;
}
function badge(text, tone = "") {
  const n = node("span", null, "badge " + tone);
  n.append(node("span", null, "dot"), document.createTextNode(text));
  return n;
}
function empty(target, title, description, glyph = "box") {
  const n = node("div", null, "empty");
  const i = node("span");
  i.innerHTML = icon(glyph);
  n.append(i, node("strong", title), node("p", description));
  $(target).replaceChildren(n);
}
function table(target, headers, rows, className) {
  const wrapper = node("div", null, "table-scroll"),
    t = node("table"),
    head = node("thead"),
    hr = node("tr"),
    body = node("tbody");
  if (className) t.className = className;
  headers.forEach((h) => hr.append(node("th", h)));
  head.append(hr);
  rows.forEach((cells) => {
    const tr = node("tr");
    cells.forEach((value) => {
      const td = node("td");
      td.append(
        value instanceof Node
          ? value
          : document.createTextNode(
              value == null || value === "" ? "—" : String(value),
            ),
      );
      tr.append(td);
    });
    body.append(tr);
  });
  t.append(head, body);
  wrapper.append(t);
  $(target).replaceChildren(wrapper);
}
function titleCell(title, subtitle, glyph) {
  const n = node("div", null, "cell-title");
  n.tabIndex = 0;
  n.title = [title, subtitle].filter(Boolean).join("\n");
  if (glyph) {
    const i = node("span");
    i.dataset.icon = glyph;
    i.innerHTML = icon(glyph);
    n.append(i);
  }
  const text = node("div", title);
  if (subtitle) text.append(node("div", subtitle, "cell-meta"));
  n.append(text);
  return n;
}
function meter(value, accent) {
  if (typeof value !== "number" || !Number.isFinite(value))
    return node("span", "—", "muted");
  const percent = Math.round(Math.max(0, Math.min(100, value))),
    n = node("div", null, "meter"),
    track = node("div", null, "meter-track"),
    fill = node("div", null, "meter-fill");
  if (accent) fill.classList.add(accent);
  fill.style.width = percent + "%";
  track.append(fill);
  n.append(track, node("span", percent + "%"));
  return n;
}
function vramMeter(total, used) {
  if (total == null || total <= 0 || used == null)
    return node("span", "—", "muted");
  const pct = Math.round(Math.max(0, Math.min(100, (used / total) * 100))),
    n = node("div", null, "meter vram-meter"),
    track = node("div", null, "meter-track"),
    fill = node("div", null, "meter-fill");
  fill.classList.add("vram");
  fill.style.width = pct + "%";
  track.append(fill);
  const label = node("span", (used / 1024 ** 3).toFixed(1).replace(".", ",") + " / " + (total / 1024 ** 3).toFixed(1).replace(".", ",") + " ГБ");
  n.append(track, label);
  return n;
}
function vramCell(usage) {
  if (!usage) return node("span", "—", "muted");
  const total = usage.vramTotalBytes;
  const used = usage.vramUsedBytes;
  return vramMeter(total, used);
}
function date(value) {
  const d = new Date(value);
  return value && !Number.isNaN(d.valueOf())
    ? d.toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
}
const statuses = {
  QUEUED: ["В очереди", "notice"],
  ACCEPTED: ["Принято", "info"],
  RUNNING: ["Обработка", "info"],
  AWAITING_PUBLICATION: ["Ожидает публикации", "notice"],
  ASSIGNED: ["Назначено", "info"],
  PUBLISHING: ["Публикация", "info"],
  SUCCEEDED: ["Готово", "good"],
  PARTIAL: ["Частично готово", "notice"],
  FAILED: ["Ошибка", "danger"],
  REJECTED: ["Отклонено", "danger"],
  CANCELLED: ["Отменено", ""],
  CANCELLING: ["Отмена", "notice"],
  RELEASING: ["Возврат", "notice"],
  RELEASED: ["Передано в резерв", ""],
};
const operations = {
  "media.transcode": "Обработка видео",
  "media.transcribe": "Распознавание речи",
  "media.subtitles": "Субтитры",
  "media.generate": "Генерация изображений",
  "diagnostics.collect": "Сбор ошибок",
  "social.publish.video": "Публикация видео",
  "social.prepare.video": "Подготовка видео",
};
function renderJobs(target, jobs, hasSite) {
  if (!jobs.length)
    return empty(
      target,
      hasSite ? "Заданий пока нет" : "Сначала подключите сайт",
      hasSite
        ? "Здесь появятся задания выбранного сайта."
        : "Добавьте сайт в разделе «Сайты», чтобы отправлять задания.",
      "list",
    );
  table(
    target,
    ["Задание", "Статус", "Прогресс", "Обновлено", "Подробности"],
    jobs.map((j) => [
      titleCell(
        operations[j.type] || j.type,
        [SpeechStatus.jobStages[j.stage], j.id].filter(Boolean).join(" · "),
        "file",
      ),
      badge(...(statuses[j.status] || [j.status, ""])),
      meter(j.progress == null ? null : j.progress * 100),
      date(j.updatedAt),
      j.error ? errorDetails(j.error, j.id) : "—",
    ]),
  );
}
function renderDevices(target, devices) {
  if (!devices.length)
    return empty(
      target,
      "Нет подключённых устройств",
      "Добавьте Mac или Windows, чтобы выполнять обработку медиа.",
      "monitor",
    );
  const manage = target === "deviceList";
  table(
    target,
    [
      "Устройство",
      "Подключение",
      "CPU / RAM / VRAM",
      "Роль",
      ...(manage ? ["Действие"] : []),
    ],
    devices.map((d) => {
      const cpu = d.online ? meter(d.usage?.cpuPercent) : node("span", "—", "muted");
      const ram = d.online ? meter(d.usage?.memoryUsedPercent) : node("span", "—", "muted");
      const vram = d.online ? vramMeter(d.usage?.vramTotalBytes, d.usage?.vramUsedBytes) : node("span", "—", "muted");
      const resources = node("div", null, "resources-cell");
      cpu.setAttribute("aria-label", "CPU");
      ram.setAttribute("aria-label", "RAM");
      vram.setAttribute("aria-label", "VRAM");
      resources.append(cpu, ram, vram);
      return [
        titleCell(d.name, d.id, "monitor"),
        badge(
          !d.enabled ? "Отключено" : d.online ? "В сети" : "Не в сети",
          !d.enabled ? "" : d.online ? "good" : "",
        ),
        resources,
        d.priority > 0 ? "Основной" : "Помощник",
        ...(manage ? [deviceManageButton(d)] : []),
      ];
    }),
    "devices-table",
  );
}
function deviceManageButton(device) {
  const button = node("button", "Управлять", "button quiet");
  button.type = "button";
  button.dataset.deviceSelect = device.id;
  button.setAttribute(
    "aria-label",
    "Управлять устройством «" + device.name + "»",
  );
  button.disabled = !!state.deviceActionId;
  button.addEventListener("click", () => selectDevice(device.id));
  return button;
}
const purposes = {
  RECOGNITION: "Распознавание речи",
  TRANSLATION: "Перевод",
  GENERATION: "Генерация изображений",
};
function byteSize(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0)
    return "—";
  const gb = bytes / 1024 ** 3;
  return gb >= 1
    ? gb.toFixed(1).replace(".", ",") + " ГБ"
    : Math.round(bytes / 1024 ** 2) + " МБ";
}
function memoryRatio(total, free) {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) return "—";
  return (Math.max(0, total - free) / 1024 ** 3).toFixed(1).replace(".", ",") + "/" + (total / 1024 ** 3).toFixed(1).replace(".", ",") + " ГБ";
}
// Every catalog entry is a file on huggingface.co; the repository page is the
// model card, which is what an operator needs in order to read about it.
function modelCard(model) {
  const source = model.downloadUrl || model.files?.[0]?.url;
  if (!source) return null;
  try {
    const parts = new URL(source).pathname.split("/").filter(Boolean);
    const cut = parts.indexOf("resolve");
    const repo = (cut > 0 ? parts.slice(0, cut) : parts.slice(0, 2)).join("/");
    return repo ? new URL("/" + repo, source).href : null;
  } catch {
    return null;
  }
}
// What the model asks of a device, in the operator's terms rather than the
// raw catalog fields.
function modelNeeds(model) {
  const parts = [byteSize(model.downloadBytes)];
  if (model.purpose === "GENERATION") {
    parts.push(model.executor === "stable-diffusion.cpp" ? "Q4 · предложенная модель" : "полный пакет");
    return parts.join(" · ");
  }
  if (model.minimumRamBytes)
    parts.push((model.memoryRequirementsVerified === false ? "Ориентир RAM " : "ОЗУ от ") + byteSize(model.minimumRamBytes));
  if (model.minimumVramBytes)
    parts.push((model.memoryRequirementsVerified === false ? "ориентир VRAM " : "VRAM от ") + byteSize(model.minimumVramBytes));
  if (model.purpose === "RECOGNITION" && model.recognitionLanguages?.length)
    parts.push(model.recognitionLanguages.length + " языков");
  // A pairwise model lists its few directions; a multilingual one holds
  // thousands, so it gets a count instead.
  const directions = model.translationDirections || [];
  if (model.purpose === "TRANSLATION" && directions.length)
    parts.push(
      directions.length <= 4
        ? directions.map((d) => d.source + " → " + d.target).join(", ")
        : directions.length + " направлений перевода",
    );
  return parts.join(" · ");
}
const jobOperations = {
  "media.transcode": "Обработка видео",
  "media.transcribe": "Распознавание речи",
  "media.subtitles": "Субтитры",
  "media.generate": "Генерация изображений",
  "social.publish.video": "Публикация видео",
  "social.prepare.video": "Подготовка видео",
};
// Where the entry came from: the repository page carries the model card an
// operator reads before adding or replacing anything.
function modelCardLink(model) {
  const href = modelCard(model);
  if (!href) return null;
  const link = node("a", "Карточка модели на huggingface.co");
  link.href = href;
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  return link;
}
function modelPurposeCell(model) {
  const cell = node("div", null, "model-heading");
  const tags = node("div", null, "model-tags");
  (model.operations || []).forEach((op) =>
    tags.append(node("span", jobOperations[op] || op, "model-tag")),
  );
  if (!tags.childElementCount)
    tags.append(node("span", purposes[model.purpose] || "Назначение не указано", "model-tag"));
  cell.append(tags, node("span", modelNeeds(model), "cell-meta"));
  if (model.sizeTier) cell.append(node("span", ({SMALL: "Лёгкая", MEDIUM: "Средняя", LARGE: "Тяжёлая"})[model.sizeTier], "cell-meta"));
  if (model.description) cell.append(node("span", model.description, "model-description"));
  if (model.purpose === "GENERATION") cell.append(node("span", "Включены веса, текстовый кодировщик и VAE. Запуск генерации ещё не проверен.", "model-description"));
  return cell;
}
function modelCompatibilityCell(model) {
  const d = state.devices.find(d => d.id === $("modelDeviceSelect").value);
  const result = ModelCompatibility.assess(model, ModelCompatibility.environment(d?.usage, d?.online));
  const cell = node("div", null, "model-heading");
  cell.append(badge(result.label, ({ok: "good", no: "danger", wait: "notice"})[result.level] || ""), node("span", result.reason, "model-description"));
  return cell;
}
async function installCatalogModel(model, d, button) {
  button.disabled = true;
  try {
    const result = await api("/api/v2/admin/devices/" + d.id + "/commands", { method: "POST", mutate: true,
      body: JSON.stringify({ requestId: crypto.randomUUID(), type: "MODEL_INSTALL", modelId: model.id, modelRevision: model.revision }) });
    button.textContent = "Установка запрошена";
    button.title = "Запрос: " + result.requestId;
    const poll = async () => {
      try {
        const command = await api("/api/v2/admin/devices/" + d.id + "/commands/" + result.requestId);
        if (command.status === "SUCCEEDED") {
          button.textContent = "Установлена";
          await reloadCatalog();
          return;
        }
        if (command.status === "FAILED") {
          button.disabled = false;
          button.textContent = "Повторить установку";
          button.title = command.error?.message || "Не удалось установить модель.";
          return;
        }
        button.textContent = command.progress == null ? "Ожидает воркер" : "Загрузка " + Math.round(command.progress * 100) + "%";
        if (button.isConnected) setTimeout(poll, 3000);
      } catch (error) {
        button.textContent = "Обновите статус";
        button.title = "Проверка статуса прервана. Обновите каталог.";
      }
    };
    setTimeout(poll, 1000);
  } catch (error) { button.disabled = false; report(error); }
}
function modelActionCell(model) {
  if (state.role !== "OWNER") return node("span", "", "muted");
  const cell = node("div", null, "actions");
  const d = state.devices.find(d => d.id === $("modelDeviceSelect").value);
  if (d) {
    const installed = state.placements?.some(p => p.deviceId === d.id && p.modelId === model.id && p.revision === model.revision);
    const install = node("button", installed ? "Установлена" : "Установить", "button quiet");
    const enoughDisk = d.usage?.workDiskAvailable && d.usage.freeDiskBytes >= model.downloadBytes + 8 * 1024 ** 2;
    const fit = ModelCompatibility.assess(model, ModelCompatibility.environment(d.usage, d.online));
    install.disabled = installed || !d.online || !enoughDisk || fit.level === "no";
    if (!enoughDisk) install.title = "Недостаточно места на диске или ресурсы ещё неизвестны.";
    install.addEventListener("click", () => installCatalogModel(model, d, install));
    cell.append(install);
  }
  const remove = node("button", "Убрать", "button danger");
  remove.type = "button";
  remove.disabled = !!state.modelActionKey;
  remove.addEventListener("click", () => removeCatalogModel(model));
  cell.append(remove);
  return cell;
}
function renderModels(target, models) {
  if (!models.length)
    return empty(
      target,
      "Каталог пуст",
      "Добавьте модель, чтобы устройства могли её получить.",
    );
  table(
    target,
    ["Модель", "Назначение", "Совместимость", "Источник", ""],
    [...models].sort((a, b) => Number(b.executor === "stable-diffusion.cpp") - Number(a.executor === "stable-diffusion.cpp") || a.downloadBytes - b.downloadBytes).map((m) => [
      titleCell(m.id, m.revision, "box"),
      modelPurposeCell(m),
      modelCompatibilityCell(m),
      modelCardLink(m) || "—",
      modelActionCell(m),
    ]),
  );
}
function details(target, pairs) {
  const list = node("div", null, "detail-list");
  pairs.forEach(([label, value]) => {
    const item = node("div");
    item.append(
      node("p", label, "detail-label"),
      node("p", value ?? "—", "detail-value"),
    );
    list.append(item);
  });
  $(target).replaceChildren(list);
}
function readableStamp(value) {
  const formatted = date(value);
  return formatted !== "—" ? formatted : value || "ещё не было";
}
function renderOps(data, diagnostics) {
  state.ops = data;
  state.opsDiagnostics = diagnostics;
  const paused = !!data.maintenance;
  const preparationText = {
    waiting: data.running || data.offered ? "Ожидаем завершения назначений" : "Создаём резервную копию",
    error: "Ошибка резервного копирования. Проверьте журнал сервера и повторите подготовку.",
    ready: "Копия сохранена. Можно обновлять сервер. После установки возобновите выдачу.",
  }[data.updatePreparation] || "Не подготовлен";
  details("ops", [
    ["Режим", paused ? "Выдача заданий приостановлена" : "Выдача заданий включена"],
    ["В очереди", data.queued],
    ["Назначается", data.offered],
    ["В работе", data.running],
    ["Готовность к обновлению", preparationText],
  ]);
  $("opsIssueTitle").textContent = paused ? "Возобновление работы" : "Пауза выдачи заданий";
  $("opsIssueHint").textContent = paused
    ? "Снять паузу и снова передавать задания подключённым устройствам."
    : "Новые задания останутся в очереди. Уже запущенные продолжат работу.";
  $("opsMaintenanceOn").hidden = paused;
  $("opsMaintenanceOn").disabled = paused;
  $("opsMaintenanceOff").hidden = !paused;
  $("opsMaintenanceOff").disabled = !paused;
  $("opsPrepare").disabled = ["waiting", "ready"].includes(data.updatePreparation);
  const diagRows = diagnostics ? [
    ["Журнал ошибок, событий", diagnostics.events],
    ["Журнал ошибок, групп", diagnostics.groups],
    ["Журнал ошибок, файл", byteSize(diagnostics.dbBytes)],
    ["Потери квоты / диска / спама / fallback",
      [diagnostics.lostQuota, diagnostics.lostDisk, diagnostics.lostSpam, diagnostics.lostFallback].join(" / ")],
    ["Журнал, свободный бюджет", byteSize(diagnostics.freeBytes)],
    ["Защищённые примеры", diagnostics.protectedExamples + " / " + byteSize(diagnostics.protectedBytes)],
    ["Предупреждение по диску", diagnostics.diskWarning ? "Да — избранное не удаляется скрытно" : "Нет"],
    ["Последняя очистка", readableStamp(diagnostics.lastPruneAt)],
  ] : [];
  if (diagnostics?.lastPruneError) diagRows.push(["Ошибка очистки", diagnostics.lastPruneError]);
  details("opsDiagnostics", diagRows);
  $("opsDiagnosticsFold").hidden = !diagnostics;
  $("stat-queued").textContent = data.queued ?? "—";
  $("stat-running").textContent = data.running ?? "—";
}

const auditLabels = {
 CATALOG_IMPORTED:"Каталог моделей обновлён", COMMAND_ENQUEUED:"Команда отправлена устройству",
 OWNER_BOOTSTRAP:"Создан аккаунт владельца", OWNER_PASSWORD_RESET:"Пароль владельца сброшен", ADMIN_LOGIN:"Вход в панель",
 SITE_CREATED:"Сайт добавлен", SITE_DELETED:"Сайт удалён", DEVICE_CREATED:"Устройство добавлено", DEVICE_DELETED:"Устройство удалено",
 TOKEN_ISSUED:"Выдан токен подключения", TOKEN_REVOKED:"Токен подключения отозван", RESTORE_SEALED:"Завершено восстановление из копии",
 JOB_QUEUED:"Задание добавлено в очередь", JOB_ASSIGNED:"Задание назначено устройству", JOB_RUNNING:"Началась обработка",
 JOB_AWAITING_PUBLICATION:"Результат загружен, ожидает публикации", PUBLICATION_CLAIMED:"Сайт начал публикацию",
 JOB_SUCCEEDED:"Задание завершено", JOB_PARTIAL:"Задание завершено частично", JOB_FAILED:"Ошибка обработки",
 JOB_REJECTED:"Задание отклонено", JOB_CANCELLED:"Задание отменено", JOB_CANCELLING:"Запрошена отмена задания",
 JOB_RELEASED:"Задание передано в резерв", JOB_RELEASING:"Запрошен возврат задания",
 DEVICE_CONNECTED:"Устройство подключилось", DEVICE_UPDATED:"Настройки устройства изменены",
 SITE_UPDATED:"Настройки сайта изменены", SITE_CANCEL_ALL:"Запрошена отмена заданий сайта",
 ACCOUNT_CREATED:"Аккаунт создан", ACCOUNT_UPDATED:"Аккаунт изменён",
 TRANSFER_SOURCE:"Устройство запросило исходный файл", ARTIFACT_PROPOSED:"Результат подготовлен",
 MAINTENANCE_ON:"Выдача заданий приостановлена", MAINTENANCE_OFF:"Выдача заданий возобновлена",
 BACKUP:"Создана резервная копия", LOGIN:"Вход в панель", LOGOUT:"Выход из панели",
 DIAGNOSTICS_FAVORITE:"Изменено избранное журнала ошибок", DIAGNOSTICS_STATUS:"Изменён статус ошибки",
 DIAGNOSTICS_NOTE:"Добавлена заметка журнала ошибок", DIAGNOSTICS_EXAMPLE:"Изменён пример журнала ошибок",
 DIAGNOSTICS_SETTINGS:"Изменён срок хранения журнала ошибок", DIAGNOSTICS_PRUNE:"Запущена очистка журнала ошибок",
 DIAGNOSTICS_BACKUP:"Создана копия журнала ошибок",
};
const jobErrorLabels = {
 ...SpeechStatus.errorLabels,
 SOURCE_GRANT_TIMEOUT:"Сайт не выдал ссылку на исходный файл. Проверьте доступность и разрешённый адрес хранилища.",
 UPLOAD_GRANT_TIMEOUT:"Сайт не выдал разрешение на загрузку результата.",
 WAIT_TIMEOUT:"Обработчик не получил ответ за отведённое время.",
 INVALID_REQUEST:"Параметры задания не прошли проверку сервиса.",
 SOURCE_DOWNLOAD_FAILED:"Не удалось скачать исходный файл.", UPLOAD_FAILED:"Не удалось загрузить результат в хранилище.",
 GPU_UNAVAILABLE:"Аппаратное ускорение недоступно. Проверьте выбранный режим и установленный движок.",
 FFMPEG_FAILED:"Ошибка кодирования видео.", PLAYLIST_INVALID:"Результат содержит некорректный список видеофайлов.",
 LEASE_EXPIRED:"Истекло время разрешения на выполнение задания.",
};
function errorDetails(error, jobId) {
 const details = node("details", "", "error-details");
 details.append(node("summary", "Подробнее"));
 details.append(node("p", error ? (jobErrorLabels[error.code] || "Задание завершилось с ошибкой.") : "Подробности этой ошибки не сохранились."));
 if(error?.code) details.append(node("code", "Код: " + error.code));
 if(error?.message) details.append(node("p", error.message));
 if(jobId) details.append(node("code", "Задание: " + jobId));
 return details;
}
function renderAudit(items) {
 if(!items.length) return empty("audit", "События не найдены", "Измените фильтры или период.", "file");
 table("audit",["Время","Действие","Участник","Задание","Подробности"],items.map(a=>{
   const failure=/FAILED|ERROR|REJECTED/.test(a.kind);
   const job=node("div", "", "audit-job");
   if(a.jobId){job.append(node("span",a.jobId,"code"));const history=node("button","История","button quiet");history.type="button";history.onclick=()=>{$("auditFilters").reset();$("auditJob").value=a.jobId;void loadAudit("reset")};job.append(history)}else job.textContent="—";
   return [date(a.at),badge(auditLabels[a.kind] || "Событие диспетчера", failure?"danger":""),titleCell(a.principalName || a.principalId,a.principalName?a.principalId:null),job,failure?errorDetails(a.error,a.jobId):"—"];
 }));
}
