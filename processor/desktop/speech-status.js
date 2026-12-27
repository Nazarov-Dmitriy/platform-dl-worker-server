// Shared by the dispatcher panel and desktop app (copied by processor's build).
(function (root) {
  const jobStages = {
    GENERATING: "Генерация изображения",
    WAITING_SOURCE: "Ожидаем исходный файл",
    DOWNLOADING: "Скачивание",
    ANALYZING: "Подготовка аудио",
    TRANSCODING: "Обработка видео",
    TRANSCRIBING: "Распознавание речи",
    TRANSLATING: "Перевод",
    PACKAGING: "Сборка результата",
    UPLOADING: "Загрузка результата",
    WAITING_UPLOAD: "Ожидаем разрешение на загрузку",
    WAITING_PUBLICATION: "Подтверждение результата",
    WAITING_CREDENTIAL: "Ожидаем доступ к боту",
    SENDING: "Отправка в Telegram",
    STOPPING: "Остановка",
  };
  const errorLabels = {
    UNSUPPORTED_LANGUAGE: "Этот язык распознавания не поддерживается каталогом.",
    UNSUPPORTED_SOURCE: "Нужен аудиофайл, а не HLS, субтитры или картинка.",
    TRANSCRIBE_FAILED: "Распознавание речи не удалось.",
    EMPTY_TRANSCRIPT: "Модель не вернула текст.",
    LANGUAGE_DETECTION_FAILED: "Не удалось определить язык аудио.",
    MODEL_NOT_INSTALLED: "На устройстве нет активной модели распознавания.",
    OPERATION_UNAVAILABLE: "Сейчас нет исполнителя для распознавания речи.",
    DURATION_LIMIT: "Аудио длиннее допустимого лимита.",
    GPU_UNAVAILABLE: "Ускорение на видеокарте недоступно для установленного движка речи.",
    INVALID_MEDIA_DURATION: "Не удалось прочитать длительность аудио.",
  };

  function gpuAllowed(build) {
    return !build || build === "cuda" || build === "metal";
  }

  function chipPhase({ whisperOk, recognitionActive, wanted = true }) {
    if (!wanted) return "stopped";
    if (whisperOk && recognitionActive) return "idle";
    if (whisperOk === false) return "error";
    return "stopped";
  }

  function readyLine({ whisperOk, recognitionActive, wanted = true }) {
    if (!wanted) return "Распознавание речи на этом компьютере выключено в списке задач.";
    if (whisperOk === false)
      return "Распознавание не готово: нет whisper-cli. Проверьте готовность в настройках. Пока функция не считается доступной.";
    if (!recognitionActive)
      return "Движок есть, но нет активной модели речи. Сайт не получит расшифровку, пока не откроете «Модели».";
    if (whisperOk)
      return "Распознавание речи готово: движок и модель на месте. Это сплошной текст оригинала, не субтитры.";
    return "Сначала проверьте готовность распознавания речи в настройках.";
  }

  const api = { jobStages, errorLabels, gpuAllowed, chipPhase, readyLine };
  root.SpeechStatus = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
