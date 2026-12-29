# opencode-model-schedule — инструкции и память для агентов

## Проект

- Пакет: `@mucklorna/opencode-model-schedule` — OpenCode V2 плагин (server + RPC + TUI + Desktop GUI), выбирает дефолтную модель по расписанию: окна, дни недели, IANA-таймзоны, `dateRange`, праздники Nager.Date (+ CN-фолбэк `NateScarlet/holiday-cn`).
- Репозиторий: `mucklorna/opencode-model-schedule`; id плагина/RPC/GUI — `model-schedule`; файл расписания по умолчанию — `~/.config/opencode/model-schedule.jsonc` (`$XDG_CONFIG_HOME/opencode/model-schedule.jsonc`).
- Где память проекта:
  - `PLAN.md` — план v4, контракты, реализованные отклонения, риски и текущее состояние; обновлять при значимых изменениях.
  - `docs/ARCHITECTURE.md`, `README.md`, `CHANGELOG.md`.
  - `.remember/` и `.superpowers/` — локальная негитимая память (сейчас в этом репозитории отсутствуют).
  - Глобальные инструкции — `~/.config/opencode/AGENTS.md`.

## Структура

- `src/` — `index.ts` (адаптер: transform, RPC, события реестра, heartbeat), `engine.ts` (снапшоты, валидация, статус), `parse.ts`, `jsonc.ts` (`stripJsonc`, `parseJsoncFriendly`), `match.ts` (чистые `pickModel`/`nextBoundary`/`zonedParts`/`zonedWallToUtc`), `describe.ts` (человекочитаемое расписание), `holidays.ts`, `scheduleFile.ts`, `options.ts`, `status.ts`, `rpc.ts`, `tui.ts`, `wiring.ts`, `diagnostics.ts`, `types.ts`.
- `gui/init.ts` + `gui/plugin.toml` — Desktop GUI (контракт 1.22). **GUI-песочница не может импортировать runtime из `../src`** — только `import type { ScheduleStatus } from "../src/status.ts"`. Таблицу `HINTS` в `gui/init.ts` держать синхронно с `issueHint` в `src/status.ts` (проверяется тестом `test/gui.test.ts`).
- `test/*.test.ts` — bun:test. `scripts/check-commit.mjs` — конвенциональные заголовки коммитов, `scripts/release-notes.mjs` — заметки релиза, `.githooks/prepare-commit-msg` — трейлер `Co-authored-by`.
- `docs/screenshots/` — PNG для README; при изменении GUI пересоздавать.

## Команды и проверки

- `bun install --frozen-lockfile`
- `bun test` — 185 тестов (актуально на 29.12.2026).
- `bun test --coverage` — порог в `bunfig.toml`: `lines = 0.9, functions = 0.9`, Bun проверяет **каждый файл**; `scripts/**` исключён. Сейчас ~98% строк / ~98% функций.
- `bun run typecheck` (src) и `bun run typecheck:gui` (gui), вместе — `bun run check`.
- Перед завершением задачи все проверки должны быть зелёными; результат подтверждать выводом команд.

## Конвенции

- Коммиты: `type(scope): summary` (≤72 символов, без точки в конце), conventional types: `feat`, `fix`, `test`, `docs`, `chore`, `refactor`, `perf`, `ci`, `build`, `style`, `revert`. Коммиты подписываются GPG (`669C3D4381BC5CC6`), hook добавляет `Co-authored-by: opencode`.
- Тесты и примеры: только вымышленные провайдеры/модели — `Acme/acme-fast`, `Acme/acme-budget`, `Acme/acme-fallback`, `OtherProvider/other-model`. Реальные имена провайдеров/моделей не использовать.
- **Приватность:** в документации, тестах, скриншотах и коммитах не должно быть реальных имён пользователей и локальных путей; в скриншотах/README использовать `C:\Users\mucklorna` или `~`. Не логировать и не коммитить секреты.
- `bunfig.toml`: не возвращать старые ключи `line`/`function` — Bun их игнорирует; работают только `lines`/`functions` дробями 0..1.
- `ScheduleStatus` (`src/status.ts`) и JSON-схема `statusSchema` (`src/rpc.ts`, `additionalProperties: false`) должны меняться синхронно; обязательные поля перечислены в `required`. Фикстуры статуса в `test/tui.test.ts` и `test/rpc-wiring.test.ts` обновлять при добавлении полей.
- Статус: `issues: StatusIssue[]` (`level`, `code`, `message`, `path?`), коды `file-missing`, `file-unreadable`, `invalid-json`, `invalid-schedule`, `no-valid-rules`, `refresh-failed`, `warning`; `state: ok|missing|invalid`; `lastGoodKept`; `schedule: ScheduleRuleSummary[]` (человекочитаемые правила, `active` у выбранного правила). Подсказки — `issueHint` (TUI) и `HINTS` (GUI); копирайт в TUI/GUI/README держать согласованным.
- Ошибки файла: отсутствующий/невалидный файл не меняет дефолт; если было валидное расписание — оно остаётся (`lastGoodKept: true`). Сообщения короткие и человекочитаемые; `Invalid JSON at line L, column C: …` без дублирования «invalid JSON in the schedule file: invalid JSON…».
- JSONC: комментарии `//` и `/* */`, trailing commas; `#` не поддерживается. `parseJsoncFriendly` также оборачивает ошибки `stripJsonc` (unterminated string/block comment).
- Праздники: основной источник Nager.Date; для `country: "CN"` при отказе Nager — `NateScarlet/holiday-cn` (raw GitHub → jsDelivr, только `isOffDay: true`); overrides `when.holidays.dates/file` приоритетнее.
- GUI: использовать семантические токены темы (`text-strong`, `text-weak`, `status-danger(-bg)`, `status-warning`, `status-success`, `surface-1`, `border-weak`, `accent`); `ui.badge` с `variant` доступен с контракта 1.22; callout — `ui.col` с `pad`/`radius`/`border`/`fill`; пути — `mono: true, selectable: true`; кнопка Refresh с иконкой `refresh`. В панели: бейдж состояния, карточка ошибки/подсказки, модель + правило, мета (правила/следующее изменение), блок `SCHEDULE`, предупреждения, разделитель, путь, Refresh.
- TUI `statusLines`: ошибка/подсказка/`Note:` идут первыми, затем модель, `Rules: none` или `N of M valid`, `Next change`, `Schedule:` со строками `Rule N: <условие> → provider/model (active)`, `Warnings:` списком, `Schedule file:`.

## Безопасность и CI

- CodeQL alert #1 (`js/incomplete-url-substring-sanitization`) исправлен в `eaae59d` (`test/holidays.test.ts` — `new URL(...).hostname === "raw.githubusercontent.com"`). В новом коде не проверять URL через `String(url).includes(...)` — только `new URL(url).hostname`.
- Dependency Graph и Dependabot alerts включены (`PUT /repos/.../vulnerability-alerts`), поэтому `dependency-review` в PR работает. Если PR от Copilot Autofix приходит без conventional-заголовка, применять правку в `main` своим коммитом и закрывать PR/ветку.
- CI (`.github/workflows/ci.yml`): тесты на ubuntu-latest (`bun test --coverage`) и windows-latest (`bun test`), typecheck src+gui, zizmor+actionlint, dependency-review (PR), commit-messages (PR/push). CodeQL — `codeql.yml`; релизы — `release-please.yml`; публикация — `publish.yml` по тегу `v*`.
- Публикация: `publish.yml` проверяет совпадение версий `package.json`/`gui/plugin.toml`/тега, запускает тесты, `npm publish` (Trusted Publishing OIDC, provenance), cosign-подпись, GitHub attestation и GitHub Release с tarball/bundle/SHASUMS. Не публиковать вручную из локального окружения без необходимости.
- Версии синхронизированы в `package.json`, `.release-please-manifest.json`, `gui/plugin.toml`; `test/workflows.test.ts` это проверяет. release-please: `feat` → minor, `fix` → patch; `test`/`docs`/`chore` версию не поднимают (ручной релиз `1.2.1` сделан отдельным `chore(release): 1.2.1`).

## Текущее состояние (29.12.2026)

- Опубликован `1.2.1` (npm `latest`, GitHub Release `v1.2.1`, тег `v1.2.1`). Теги: `v1.0.0`, `v1.0.1`, `v1.1.0`, `v1.2.0` (пересоздан на чистой истории), `v1.2.1`.
- `main` зелёный: CI, CodeQL, Release please; открытых PR и лишних веток нет (PR #7 / `alert-autofix-1` закрыты и удалены).
- Ручной шаг: `npm unpublish @mucklorna/opencode-model-schedule@1.2.0 --force` требует 2FA — старый tarball `1.2.0` ещё доступен в npm, хотя `latest` уже `1.2.1`.
- В `docs/screenshots/` 4 скриншота (active, setup-needed, invalid-json, invalid-rules), путь в них — `C:\Users\mucklorna\…`; README содержит раздел Screenshots, TUI-пример и установку из консоли (`opencode plugin add @mucklorna/opencode-model-schedule`).
