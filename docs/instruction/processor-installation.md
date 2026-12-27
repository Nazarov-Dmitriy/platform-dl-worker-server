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
автозагрузке ОС), «Подключаться к серверу автоматически» (по умолчанию включено:
поднимать подключение при каждом открытии приложения, доступно после сохранения
подключения) и «Включать сборки GitHub автоматически» (по умолчанию включено).
Они хранятся в `settings.json` (`launch.autoConnect`, `launch.ciAutoStart`)
профиля приложения.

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

Сборка выполняется на Mac с Apple Silicon и macOS 13 или новее. Для сборки нужен
Node.js 22.12 или новее, а Homebrew используется для установки FFmpeg и whisper-cli.

1. В `processor/` выполнить `npm ci` и `npm run desktop:dist`. Обычная локальная
   сборка автоматически получает ad-hoc подпись. Сертификат Apple Developer,
   учётные данные Apple и нотарификация для этого не нужны. Результат —
   `releases/macos/` (`.dmg`, `mac-arm64/Worker Processor.app`).
2. Запуск без установки: открыть `releases/macos/mac-arm64/Worker Processor.app`
   напрямую. Папку `.app` не разбирать; переносить целиком.
3. Установка из `.dmg`: перетащить Worker Processor в «Программы» и открыть.
   Если macOS блокирует запуск вашей локальной сборки, после попытки открытия
   используйте «Системные настройки» → «Конфиденциальность и безопасность» →
   «Всё равно открыть». [Инструкция Apple](https://support.apple.com/ru-ru/102445).

Для распространения установите сертификат `Developer ID Application` в связку
ключей Mac и запустите `MAC_SIGN=developer npm run desktop:dist` с учётными
данными нотарификации. Поддерживаются `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`
и `APPLE_TEAM_ID`, либо `APPLE_API_KEY`, `APPLE_API_KEY_ID` и `APPLE_API_ISSUER`,
либо `APPLE_KEYCHAIN_PROFILE`. Перед упаковкой DMG скрипт проверяет подпись
приложения и прикреплённый билет нотарификации. Ошибка любой проверки останавливает сборку.

Обновление сборки: закрыть Worker через «Выйти», пересобрать, заменить `.app`
целиком; настройки и токен остаются в `~/Library/Application Support/Worker Processor`.
При запуске скачанной ad-hoc сборки macOS может снова запросить разрешение.

Проверка подписи после сборки: `codesign --verify --deep --strict --verbose=2
"releases/macos/mac-arm64/Worker Processor.app"` и
`codesign -dv --verbose=4` показывают `Signature=adhoc`.

Если подпись не нужна вообще, на Mac можно работать из исходников без упаковки:
`npm ci`, `npm run build`, `npm run desktop`. Этот запуск не касается Gatekeeper.
Собрать `.dmg` можно только на Mac; на Windows macOS-цель недоступна.
