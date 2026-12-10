# Установка обработчиков Windows/macOS/Linux

Готовое приложение Windows: `releases/windows/win-unpacked/Worker Processor.exe` от корня проекта.
[Единое место готовых сборок](../../releases/README.md). Сборки macOS/Linux создаются на соответствующей ОС.

macOS для личного использования не требует Apple Developer Program: сборка на Mac
подписывается ad-hoc автоматически и запускается локально (раздел «macOS: сборка и запуск»).


Обновлено: 2026-10-13. Сервис проверен на Windows/Linux; установка автозапуска
на свежих ОС и реальный Mac требуют приёмки.

Сначала выполнить [инструкцию запуска](processor-development.md): Node.js,
`npm ci`, `npm run build`, FFmpeg/ffprobe, рабочий каталог, ключ устройства и
`--doctor`. Модели ставятся командами панели на выбранное устройство.
Whisper требует отдельно установленного `whisper-cli` (параметр `whisperCpp`).
Локальный перевод использует поставляемые с npm Transformers.js и ONNX Runtime.

В приложении Worker три независимых переключателя на вкладке
Настройки → Подключение: «Запускать при входе в Windows» (регистрация в
автозагрузке ОС), «Подключаться к серверу автоматически» (поднимать подключение
при каждом открытии приложения, доступно после сохранения подключения) и
«Включать сборки GitHub автоматически». Они хранятся в `settings.json`
(`launch.autoConnect`, `launch.ciAutoStart`) профиля приложения.

Для автозапуска службы создать UTF-8 файл с одной строкой `PROCESSOR_TOKEN=<ключ>`.
Параметр `tokenFile` задаёт его путь. Не добавлять файл в Git.

Windows, из папки processor:

```powershell
.\packaging\install.ps1 -Config "$PWD\config.json" -TokenFile "$PWD\data\processor.token"
.\packaging\install.ps1 -Disable
```

ACL токена ограничивается владельцем и SYSTEM; создаётся одна задача при входе
текущего пользователя, без видимого окна. Ключ не включается в XML задания.
Unicode пути передаются аргументами PowerShell.

macOS/Linux, из папки processor:

```sh
CONFIG="$PWD/config.json" TOKEN_FILE="$PWD/data/processor.token" sh packaging/install.sh
sh packaging/install.sh --disable
```

macOS: LaunchAgent, автоматическое создание LaunchAgents, экранирование XML,
права 600. Linux: user systemd, экранирование путей с пробелами и `%`,
EnvironmentFile с правами 600. Для работы после выхода из сессии настроить linger.
Отключение автозапуска сохраняет текущий процесс.

Переключатель панели вызывает установщик ОС; успех подтверждается после его
выполнения. Отсутствие файла токена/службы возвращает ошибку.
Для этого нужен штатный запуск `dist/main.js <config.json>`.
Подтверждённые параметры панели переживают перезапуск.

[Модели и настоящая проверка](processor-models.md).

## macOS: сборка и запуск

Пошагово выполняются на Mac (Apple Silicon, macOS 13+). Node.js 22 и Homebrew нужны
только для сборки и первой установки зависимостей.

1. В `processor/` выполнить `npm ci` и `npm run desktop:dist`. Сборка идёт с ad-hoc
   подписью (`mac.identity: "-"`, `hardenedRuntime: false`, `timestamp: none`, без
   нотарификации): сертификат Apple Developer на этом шаге не нужен. Результат —
   `releases/macos/` (`.dmg`, `mac-arm64/Worker Processor.app`).
2. Запуск без установки: открыть `releases/macos/mac-arm64/Worker Processor.app`
   напрямую. Папку `.app` не разбирать; переносить целиком.
3. Установка из `.dmg`: перетащить Worker Processor в «Программы» и открыть. Если
   macOS пишет, что разработчик не подтверждён, разрешить один раз:
   правой кнопкой → «Открыть» → «Открыть», либо
   `xattr -dr com.apple.quarantine "/Applications/Worker Processor.app"`.

Ad-hoc подпись действует локально и не подтверждает приложение для других
пользователей: на чужом Mac скачанный `.dmg` потребует того же разрешения.
Для раздачи без предупреждений нужен Developer ID и нотарификация: сертификат
устанавливается в связку ключей Mac, а сборка запускается с `MAC_SIGN=developer`
(если в связке есть `Developer ID Application`) и переменными `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. Скрипт `processor/scripts/release.mjs`
сам это определяет и не подставляет ad-hoc, когда сертификат доступен.

Обновление сборки: закрыть Worker через «Выйти», пересобрать, заменить `.app`
целиком; настройки и токен остаются в `~/Library/Application Support/Worker Processor`.
Первый запуск без подписи после скачивания новой сборки снова потребует разрешения.

Проверка подписи после сборки: `codesign --verify --deep --strict --verbose=2
"releases/macos/mac-arm64/Worker Processor.app"` и
`codesign -dv --verbose=4` показывают `Signature=adhoc`.

Если подпись не нужна вообще, на Mac можно работать из исходников без упаковки:
`npm ci`, `npm run build`, `npm run desktop`. Этот запуск не касается Gatekeeper.
Собрать `.dmg` можно только на Mac; на Windows macOS-цель недоступна.
