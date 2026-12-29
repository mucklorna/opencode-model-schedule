# План: плагин opencode-model-schedule (v4)

Директория: C:\Users\mucklorna\github-mucklorna\opencode-model-schedule

Метод: Plan-Driven. Цель — новый пакет с нетривиальным движком расписаний (окна, дни недели, пояса, праздники); артефакт-план до кода.

Статус: актуально на 29.12.2026 — опубликована версия **1.2.1** (npm `latest`, тег `v1.2.1`, GitHub Release `v1.2.1`). Реализовано: server + RPC + TUI + Desktop GUI, человекочитаемый статус и расписание, дружественные ошибки файла, скриншоты и установка из консоли. Проверки: `bun test` — 185 тестов, покрытие ~98% строк / ~98% функций (порог 0.9 по каждому файлу, `scripts/**` исключён), `bun run check` — 0 ошибок; CI (Linux + Windows), CodeQL и workflows-lint зелёные. Ручные шаги — см. «Открытые ручные шаги».

## Цель

Плагин OpenCode (V2, server part): гибкое расписание, по слотам которого выбирается дефолтная модель любого провайдера. Слоты вида «peak 01:00-04:00 и 06:00-10:00 UTC, Пн-Пт, исключая китайские гос. праздники; всё остальное — off-peak, включая выходные и праздники».

## Изменения относительно v3 (по итогам ревью)

1. `model.variant` убран из схемы v1: `editor.default.set(providerID, modelID)` не принимает variant. Ключ `variant` в правиле — warning, правило пропускается. Вернуть в фазе `switchActive`, когда смена коснётся сессий (`Model.Ref` с `variant?`).
2. `switchActive` убран из опций v1 (не создавать иллюзию поддержки). Смена дефолта действует на сессии без явного выбора модели.
3. Вместо polling раз в 15 минут — таймер на ближайшую границу расписания + heartbeat `intervalMinutes`. Лаг на границе окна сводится к нулю.
4. Override праздников перенесён в `when.holidays.dates` / `when.holidays.file` (путь `file` относительно файла расписания); override замещает Nager по годам, встретившимся в override.
5. Зафиксированы границы: окна `[start, end)`, `dateRange` включительно с обеих сторон, `days` — по локальной дате текущего момента (не по «дню начала окна»).
6. Валидация правил вынесена из transform в асинхронный слой пересчёта; transform только применяет проверенный снапшот. Warning'и дедуплицируются.
7. `fs.watch` — за каталогом файла расписания (на Windows редакторы сохраняют через rename). При ошибке чтения/парсинга сохраняется последний валидный снапшот.
8. Имя пакета — `@mucklorna/opencode-model-schedule`, `id` плагина — `model-schedule`.
9. Инфраструктура — по образцу `@mucklorna/opencode-env-loader`: Bun 1.4.5, `bun test`, `tsc --noEmit`, release-please (Conventional Commits), publish по тегу `v*` через npm trusted publishing (OIDC), cosign + GitHub attestation, MIT, CI на win + linux.
10. Каталог создавался как не-git; позже заведён GitHub-репозиторий `mucklorna/opencode-model-schedule` и настроен npm Trusted Publisher (выполнено).

## Проверенные факты платформы (OpenCode 2.6.7, V2)

- Плагин: `Plugin.define({ id, setup })`; `setup` может вернуть cleanup. `ctx.options` — из `{ "package": "...", "options": {...} }` в `plugins`. `ctx.model.transform(cb)` синхронный, повторяется при каждом reload, «keep transforms cheap and repeatable».
- `ctx.model.list()` — только доступные chat-модели (включая включённые); `ctx.provider.list()` — провайдеры; `editor.list()` в transform — кандидаты, включая отключённые модели.
- `editor.default.set(providerID, modelID)` — два строковых аргумента. `ctx.model.reload()` пересобирает реестр и переигрывает transform'ы. Снятие регистрации transform возвращает дефолт конфига.
- Имена полей модели различаются: расписание — `providerID` + `modelID`; `editor.default.set` — два аргумента; сессия (`Model.Ref`) — `{ providerID, id, variant? }`; `opencode.json` `model` — `{ providerID, model, variant? }` или `provider/model#variant`. Соблюдать в типах и тестах, не смешивать `id` и `modelID`.
- `ctx.session.switchModel({ sessionID, model: { providerID, id, variant? } })`; `ctx.session.list({ directory, limit, parentID, archived, cursor })`. Живые сессии с явным выбором модели дефолтом не меняются.
- `ctx.session.hook("experimental.model.resolve", …)` может подменить модель на запрос, но только в пределах того же провайдера и помечен experimental — в v1 не используется.
- `Intl.DateTimeFormat` с `timeZone`: 11 520 вызовов `formatToParts` ≈ 17 мс. Достаточно для перебора минут и поиска границ.
- Bun 1.4.5: `Bun.JSONC.parse` есть; для тестируемости и переносимости используется свой стриппер JSONC.
- Nager.Date: `GET https://date.nager.at/api/v3/PublicHolidays/{year}/{CC}` без ключа. CN 2026 и 2027 — по 6 записей `global: true` (сокращённый список, календарь Госсовета в API неполон); `XX` → 404; год > 9999 или неверный формат → 400.
- npm: `@mucklorna/opencode-model-schedule` на момент планирования был свободен (404); сейчас опубликованы `1.0.0`, `1.0.1`, `1.1.0`, `1.2.1` (`latest`), старый `1.2.0` ожидает unpublish. Шаблон соседа: `bunfig.toml` с порогом покрытия, `release-please`, `publish.yml` с cosign/attest.

## Модель правил (ядро дизайна)

Правило = условия `when` (все должны совпасть; отсутствие `when` или пустой `when` = всегда true) + `model`. Побеждает ПЕРВОЕ подходящее правило. Вычисление — чистая функция.

```jsonc
{
  "rules": [
    {
      "when": {
        "tz": "UTC",
        "windows": ["01:00-04:00", "06:00-10:00"],   // [start, end), допускается через полночь
        "days": ["Mon","Tue","Wed","Thu","Fri"],     // по локальной дате момента в tz
        "holidays": {
          "country": "CN",                            // ISO 3166-1 alpha-2, верхний регистр
          "mode": "exclude",                          // include | exclude
          "dates": ["2026-02-16"],                    // inline, YYYY-MM-DD
          "file": "cn-2027.jsonc"                     // относительно файла расписания
        },
        "dateRange": { "from": "2026-01-01", "to": "2026-12-31" } // обе границы включительно
      },
      "model": { "providerID": "Acme", "modelID": "acme-fast" }
    },
    { "model": { "providerID": "Acme", "modelID": "acme-budget" } }
  ]
}
```

Семантика условий:

- `tz` — IANA-зона, по умолчанию локальная зона сервера. Смещения вида `UTC+5` не поддерживаются: warning с подсказкой ближайшей IANA-зоны, правило пропускается.
- `windows` — окна внутри суток `HH:MM-HH:MM`, границы `[start, end)`: в 04:00 окно `01:00-04:00` уже не действует. Окно через полночь `22:00-02:00` допустимо. `start == end` — невалидное окно → warning, правило пропускается. Минуты: 00–23, 00–59.
- `days` — `Mon..Sun`, проверяется по локальной дате текущего момента в `tz`. Пример: `22:00-02:00` с `days: ["Fri","Sat"]` срабатывает Пт 22:00–24:00 и Сб 00:00–02:00 (в README разъяснить «ночь пятницы»).
- `holidays`:
  - `mode: exclude` — условие истинно, только если дата НЕ праздник;
  - `mode: include` — только если дата праздник;
  - нет данных и нет override → условие ложно (правило не подходит) + warning (fail-safe к следующему/fallback-правилу). Для `exclude` это явно описано в README и покрыто тестом.
  - `country` обязателен; `mode` обязателен; `dates` и `file` опциональны.
- `dateRange` — `YYYY-MM-DD`, включительно: `from <= дата <= to` по дате в `tz`. Невалидный диапазон или формат даты → warning, правило пропускается.
- `model` — `{ providerID, modelID }`; `providerID` без `#`/`/`, `modelID` непустой. Ключ `variant` → warning, правило пропускается.
- Неизвестные ключи в `when`, `holidays`, `dateRange`, правиле, корне → warning, правило (или весь файл при ошибке корня) пропускается. Правило без `when` = fallback «всё остальное».
- Поля часовых поясов и дат считаются по локальному времени в `tz` через `Intl.DateTimeFormat`.

## Праздники: Nager.Date + кэш + override

Ноль runtime-зависимостей. `date-holidays` не используется.

1. Основной источник — Nager.Date: `GET https://date.nager.at/api/v3/PublicHolidays/{year}/{CC}`. Берутся только даты с `global: true`.
2. Кэш: `<cacheDir>/holidays/{CC}-{YYYY}.json`, где `cacheDir` — `XDG_CACHE_HOME/opencode` или `~/.cache/opencode` (как в env-loader; инъекция в тестах). Формат: `{ "fetchedAt": "<ISO>", "dates": ["YYYY-MM-DD", ...] }`. Запись атомарная (tmp + rename).
3. Свежесть — сутки. Сеть упала → используем просроченный кэш. Нет сети и нет кэша → `hasHoliday` возвращает `undefined`, правило с `holidays` не совпало + warning (один раз на страну/год на снапшот).
4. Обновление кэша — фоново, не в transform и не в `match`. Transform читает только снапшот. Refetch: при старте (для стран/годов из правил и следующего года), при смене расписания, при смене даты (переход через полночь в tz) и по heartbeat. Таймаут fetch 10 с, `AbortSignal` при выгрузке. При сетевой ошибке — backoff: не чаще раза в час на страну/год. 400/404 по стране — warning один раз, без ретраев. После обновления кэша — пересчёт модели и `reload()` только если выбранная модель изменилась.
5. Override пользователя — в `when.holidays`:
   - `dates`: массив `YYYY-MM-DD`;
   - `file`: путь относительно файла расписания; JSONC-массив дат или объект `{ "2027": ["YYYY-MM-DD", ...] }`;
   - приоритет `dates > file > Nager` по конкретной дате; года, встретившиеся в `dates`/`file`, для этой страны в Nager не запрашиваются (даже если override покрывает год частично); остальные годы — из Nager;
   - битая дата или отсутствующий файл → warning; битые даты игнорируются, файл целиком при ошибке JSON — игнорируется;
   - сценарий: календарь CN на следующий год публикуют в ноябре-декабре, API может отстать.
6. Изменение файла-override отслеживается тем же механизмом watch/debounce, что и расписание.

## Валидация правил и моделей

Валидация — асинхронная, в слое пересчёта (engine), не в transform.

- При каждом пересчёте проверяется каждое правило через `ctx.provider.list()` / `ctx.model.list()`:
  - провайдера нет → warning с именем, правило пропускается;
  - модели нет у провайдера → warning + список доступных `modelID` провайдера, правило пропускается;
  - модель есть, но `enabled: false` → warning, правило пропускается;
  - все правила невалидны или список пуст → дефолт не трогается (fail-safe).
- Перевалидация после каждого `ctx.model.reload()`/появления провайдеров (провайдер мог стать доступным позже). Событие `model.updated`/`config.updated` — триггер пересчёта.
- Warning'и дедуплицируются (ключ: правило + текст), пересобираются на каждом refresh; в лог каждое сообщение печатается один раз и снова — только если проблема исчезла и вернулась. Формат: `model-schedule: …` через `console.warn` (информационного канала нет).
- Ошибка в одном правиле не отменяет остальные валидные правила.

## Гибкое управление расписанием

- Файл по умолчанию: `~/.config/opencode/model-schedule.jsonc` (уважать `XDG_CONFIG_HOME`, как `resolveOpenCodeDir` в env-loader). В `opencode.json` только подключение плагина.
- JSONC с комментариями (`//`, `/* */`, желательно `#` не поддерживать — не стандарт JSONC). Свой стриппер `stripJsonc` (~30 строк) + тесты, не `JSON.parse` напрямую.
- Watch: `fs.watch` на **каталог** файла расписания, фильтр по имени (на Windows сохраняют через rename/delete). Debounce 500 мс. Перечитывание также по heartbeat — fallback, если событие потеряно.
- Ошибка чтения/парсинга/валидации после изменения файла → сохраняется последний валидный снапшот, warning. Первичный невалидный или отсутствующий файл → warning, дефолт не трогается.
- Изменение файла → пересчёт → `ctx.model.reload()` только если выбранная модель реально изменилась или изменилась валидность правил (иначе лишние пересборки реестра).
- Путь переопределяется опцией `scheduleFile` (абсолютный или с ведущим `~`, `~` раскрывается; относительный путь трактуется относительно текущего каталога сервера).

## Опции плагина

```jsonc
{
  "plugins": [
    {
      "package": "@mucklorna/opencode-model-schedule",
      "options": { "scheduleFile": "~/.config/opencode/model-schedule.jsonc", "intervalMinutes": 15 }
    }
  ]
}
```

- `scheduleFile` — string, по умолчанию `~/.config/opencode/model-schedule.jsonc`.
- `intervalMinutes` — число ≥ 1, по умолчанию 15; heartbeat-страховка (сон, смена системного времени, потерянное событие watch), не основной механизм переключения.
- `switchActive` в v1 отсутствует; неизвестный ключ опции → warning и значение по умолчанию (не молчаливый сбой).

## Таймер и пересчёт (engine)

- При старте: read schedule → parse → load override → holiday snapshot → validate models → snapshot → transform.
- Отдельный async-слой engine: держит текущий `Snapshot = { rules, holidays, timezoneDefault, generation }`, считает `nextBoundary` и назначает `setTimeout` на ближайшую границу; после срабатывания — пересчёт и новый таймер.
- `nextBoundary(now, rules, holidays)` — ближайший момент > `now`, когда результат `pickModel` может измениться (модель или активное правило): начало/конец окна, полночь в `tz` правила, граница `dateRange`, полночь праздникового дня. Считается перебором по минутам в пределах 8 суток (~11 520 вызовов `Intl`) и возвращает `undefined`, если смены нет.
- DST-переходы: окно, целиком попавшее в пропущенный час, не срабатывает; повторяющийся час совпадает в обоих вхождениях. `zonedWallToUtc` (два прохода через `Intl`) — утилита и тесты.
- Таймер ограничен сверху 12 часами: если следующая граница дальше или неизвестна, таймер срабатывает через 12 ч, пересчитывает границу от нового `now` и перевзводится; плюс heartbeat `intervalMinutes`.
- `setTimeout` на Windows/в Node ограничен ~24.8 сутками — не упираться в это.
- После каждого изменения снапшота: вызвать `ctx.model.reload()` (если надо), чтобы переигранный transform взял актуальный снапшот. Transform синхронный: читает последний снапшот и делает `editor.default.set(providerID, modelID)`.
- Cleanup при выгрузке: снять регистрацию transform (возврат дефолта конфига), clearTimeout/clearInterval, закрыть watcher, `AbortController.abort()` для fetch, остановить timers. Проверить в ручном тесте, что дефолт возвращается к конфигу.

## Архитектура

```
opencode-model-schedule/
- AGENTS.md             # инструкции и память для агентов
- PLAN.md               # план v4, отклонения, риски, текущее состояние
- package.json          # @mucklorna/opencode-model-schedule, type: module, exports "." -> ./src/index.ts
- tsconfig.json         # strict TypeScript
- bunfig.toml           # тесты + порог покрытия lines/functions = 0.9 (по каждому файлу)
- .editorconfig
- .gitattributes
- .gitignore
- .gitmessage
- .githooks/prepare-commit-msg
- LICENSE               # MIT
- README.md
- CHANGELOG.md          # Keep a Changelog
- release-please-config.json
- .release-please-manifest.json
- scripts/
  - check-commit.mjs    # проверка conventional-заголовков
  - release-notes.mjs   # заметки релиза из CHANGELOG
- docs/
  - ARCHITECTURE.md
  - screenshots/        # desktop-active/setup-needed/invalid-json/invalid-rules.png
- gui/
  - plugin.toml         # GUI-манифест (server-rpc, contract 1.22, entry init.ts, id model-schedule)
  - init.ts             # панель «Model Schedule»: badge, callout, schedule, Refresh; mod+alt+s / /schedule
  - tsconfig.json       # extends @opencode/plugin/gui-experimental/tsconfig.json
- src/
  - parse.ts            # parseSchedule(text, sourceFile?) -> Schedule; нормализация окон/дней/tz/dates/file
  - jsonc.ts            # stripJsonc, parseJsonc, parseJsoncFriendly
  - describe.ts         # describeWhen, describeSchedule — человекочитаемое расписание
  - match.ts            # pickModel, zonedParts, zonedWallToUtc, nextBoundary (чистые)
  - holidays.ts         # HolidayIndex, кэш, Nager-клиент + holiday-cn для CN, override-файлы
  - scheduleFile.ts     # watchFile (debounce 500, ошибки watcher игнорируются)
  - options.ts          # normalizeOptions(ctx.options, ...), ResolvedOptions
  - engine.ts           # сборка снапшота, валидация моделей, планировщик, status/issues, RPC-хук
  - diagnostics.ts      # формат `model-schedule: …`
  - status.ts           # ScheduleStatus, ScheduleRuleSummary, StatusIssue, issueHint
  - rpc.ts              # ModelSchedule = Rpc.define({ methods: status, refresh, events: updated })
  - tui.ts              # TUI-часть: `/schedule` (алиас `/ms`), statusLines, warning-тосты
  - wiring.ts           # makeValidator(ctx)
  - types.ts            # Day, MinuteWindow, When, Rule, Schedule, ParseError/ParseResult
  - index.ts            # defineModelSchedule(deps) + default export; Plugin.define({ id: "model-schedule", setup })
- test/
  - commit-message.test.ts
  - defaults.test.ts
  - describe.test.ts
  - diagnostics.test.ts
  - engine.test.ts
  - events.test.ts
  - gui.test.ts
  - holidays.test.ts
  - jsonc.test.ts
  - match-extra.test.ts
  - match.test.ts
  - options.test.ts
  - parse.test.ts
  - rpc-wiring.test.ts
  - status.test.ts
  - tui.test.ts
  - wiring-validation.test.ts
  - wiring.test.ts
  - workflows.test.ts
```

Ключевое: `match.ts` — чистые функции от `(now: Date, rules, holidays)`. Часовые пояса — только `Intl.DateTimeFormat` с `timeZone`; без luxon/date-fns-tz.

`index.ts` экспортирует `defineModelSchedule(deps)` с инъекцией (fetch, каталоги, часы, таймеры, чтение файла) для тестов; `export default defineModelSchedule()` — как `defineEnvLoader` в env-loader. Server part регистрирует `model.transform`, RPC (`status`/`refresh` + событие `updated`), подписку на `provider.updated`/`model.updated`/`config.updated`, watcher расписания и override-файлов, heartbeat и обновляет статус после каждого refresh.

## Реализованные отклонения от плана

- `nextBoundary` сканирует 8 суток и возвращает `undefined` при отсутствии смены; таймер ограничен 12 часами и перевзводится (а не 48 ч/24 ч из ранней версии плана).
- `loadOverrideFile` и `resolveOverridePath` вынесены в `holidays.ts`; override-файлы (`holidays.file`) тоже отслеживаются watcher'ом каталога.
- Добавлена перевалидация моделей по событиям реестра (`provider.updated`, `model.updated`, `config.updated`, debounce 200 мс): на старте провайдеры из `opencode.json` могут появиться позже.
- Добавлены `src/status.ts` (`ScheduleStatus`), `src/rpc.ts`, `src/tui.ts`, `gui/` (GUI-манифест и панель), `test/workflows.test.ts` (инварианты CI/release-конфига).
- Диагностики в статусе пересобираются каждый refresh; в лог каждая печатается один раз и снова — только если проблема исчезла и вернулась. Если после валидного расписания файл сломан или все правила стали невалидными, сохраняется last-known-good, а ошибка видна в `error`/`warnings`.
- Переименование проекта: `opencode-model-schedule` (пакет, каталог, id `model-schedule`, RPC/GUI id, файл `model-schedule.jsonc`, префикс логов `model-schedule:`).
- `1.0.1`: audit-исправления (перевзвод watcher при появлении каталога, публикация статуса, удаление мёртвого кода, экспорт типов).
- `1.1.0`: для `country: "CN"` при ошибке Nager.Date добавлен фолбэк на `NateScarlet/holiday-cn` (raw GitHub → jsDelivr, только `isOffDay: true`).
- `1.2.0`: дружественные ошибки файла расписания (`file-missing`, `file-unreadable`, `invalid-json`, `invalid-schedule`, `no-valid-rules`, `refresh-failed`), структурированные `issues`/`state`/`lastGoodKept`, подсказки `issueHint`/GUI `HINTS`, `parseJsoncFriendly`, современная GUI-панель (badge, callout, mono-путь, Refresh), `describeSchedule` — человекочитаемые правила в статусе и блок `SCHEDULE` в TUI/GUI, компактные TUI-строки.
- `1.2.1`: скриншоты в `docs/screenshots/` и раздел Screenshots в README, установка из консоли (`opencode plugin add @mucklorna/opencode-model-schedule`), актуализация покрытия; релиз `1.2.1` выпущен вручную (`chore(release): 1.2.1`) после переписывания истории и пересоздания `v1.2.0`.
- `nextBoundary` возвращает `undefined` при отсутствии смены; `describeSchedule` не входит в горячий путь transform — вызывается только при формировании статуса.

## Контракты

```ts
interface ModelRef { providerID: string; modelID: string }
interface HolidaysCond { country: string; mode: "include" | "exclude"; dates?: string[]; file?: string }
interface MinuteWindow { start: number; end: number }
interface When { tz?: string; windows?: MinuteWindow[]; days?: Day[]; holidays?: HolidaysCond; dateRange?: { from: string; to: string } }
interface Rule { when?: When; model: ModelRef; index: number; sourceFile?: string }
interface HolidayIndex { hasHoliday(country: string, date: string): boolean | undefined }
interface ScheduleRuleSummary { index: number; when: string; providerID: string; modelID: string; active: boolean }

function pickModel(now: Date, rules: Rule[], holidays: HolidayIndex): { model: ModelRef; ruleIndex: number } | undefined
function nextBoundary(now: Date, rules: Rule[], holidays?: HolidayIndex, maxMinutes?: number): Date | undefined
function zonedParts(now: Date, tz?: string): ZonedParts
function zonedWallToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): Date
function describeSchedule(rules: Rule[], activeRuleIndex?: number): ScheduleRuleSummary[]
```

Transform engine регистрирует один раз: `ctx.model.transform(editor => { const m = latest.model; if (m) editor.default.set(m.providerID, m.modelID) })`, `latest` — синхронно доступный снапшот (обычно один и тот же на все переигранные вызовы до следующего обновления).

## Тесты (behavior-имена)

Из v3:

- peak_window_utc_weekday_picks_peak_model
- offpeak_evening_picks_fallback_rule
- peak_window_on_chinese_holiday_picks_fallback
- weekend_picks_fallback_even_in_window
- window_crossing_midnight_matches_both_sides
- first_matching_rule_wins
- rule_out_of_date_range_is_ignored
- invalid_window_is_skipped_with_warning
- missing_holiday_data_falls_back_safely
- timezone_shift_moves_window (22:00 UTC = 06:00 Asia/Shanghai следующего дня)

Добавленные:

- window_end_is_exclusive (04:00 → fallback)
- date_range_bounds_are_inclusive
- days_use_local_date_of_current_moment (окно через полночь: Сб 01:00 при days Fri+Sat подходит, при days только Fri — нет)
- dst_spring_forward_and_fall_back_boundaries (America/New_York, март/ноябрь 2026)
- next_boundary_picks_nearest_of_window_date_and_midnight
- next_boundary_is_strictly_after_now
- inline_dates_override_nager_for_that_country_and_year
- file_override_relative_to_schedule_file
- inline_dates_win_over_file_for_same_date
- invalid_json_keeps_last_good_schedule
- missing_initial_schedule_leaves_default_untouched
- invalid_rule_variant_is_skipped_with_warning
- unknown_holiday_country_warns_once_and_falls_back
- schedule_change_reloads_only_when_selected_model_changes
- disabled_model_is_skipped_with_warning
- stale_holiday_cache_is_used_when_network_fails
- dispose_restores_default (снятие transform)
- jsonc_comments_and_trailing_commas
- utc_offset_timezone_is_rejected_with_hint

## Порядок работ и критерии готовности

1. **Scaffolding** по шаблону `opencode-env-loader`: `package.json` (`@mucklorna/opencode-model-schedule`, `type: module`, `exports "." → ./src/index.ts`, `files: ["src","README.md","CHANGELOG.md","LICENSE"]`, `@opencode/plugin ^2.6.7`, `@types/node`, `typescript`, `packageManager: bun@1.4.5`), `tsconfig.json`, `bunfig.toml` (порог покрытия 90%), `.editorconfig`, `.gitattributes`, `.gitignore`, `LICENSE` (MIT), `CHANGELOG.md`, `release-please-config.json`, `.release-please-manifest.json` (`1.0.0`). Критерий: `bun install` проходит, `bun run typecheck` — 0.
2. **TDD `jsonc.ts` + `parse.ts` + `match.ts`** по тестам из плана. Warning'и содержат номер правила (с 1) и подсказку для `UTC+5`. Критерий: `bun test` зелёный.
3. **`holidays.ts`** с инъекцией fetch/каталогов/часов; кэш, override по годам, fail-safe, backoff, атомарная запись. Критерий: тесты без реальной сети; проверка живым fetch только в ручном тесте.
4. **`scheduleFile.ts` + `options.ts` + `diagnostics.ts`**: JSONC, watch каталога, debounce, last-known-good. Критерий: тесты с записью/переименованием во временном каталоге.
5. **`engine.ts` + `nextBoundary` + DST + планировщик**: инжектируемые часы и таймеры. Критерий: тесты границ, перезагрузки только при смене модели, cleanup/возврат дефолта.
6. **`index.ts`** + `README.md`: формат правил, пример off-peak тарифа, семантика «первое правило побеждает», праздники и приоритеты override, fail-safe при отсутствии данных, границы/полночь, «дефолт только для новых сессий и сессий без явного выбора модели», ограничения (`variant`, `switchActive`, `experimental.model.resolve` не используются в v1). Критерий: `bun test` + `bun run typecheck`.
7. **CI**: `.github/workflows/ci.yml` (win + linux: `bun test`, `typecheck`, по желанию zizmor/actionlint как у env-loader), `release-please.yml`, `publish.yml` по образцу env-loader (проверка version == tag, `npm pack`, `npm publish`, cosign, attest, GitHub release). Критерий: YAML валиден, workflow-тест по образцу env-loader.
8. **Ручная проверка** в изолированном проекте (не трогая глобальный `opencode.json`): временный каталог с `.opencode/opencode.json`, абсолютный путь к плагину, schedule-файл во временном каталоге, `intervalMinutes: 1`, окна вокруг текущего времени. Проверить `opencode api get /api/model/default`, лог сервера (`model-schedule:`), переключение на границе, правку файла без рестарта, выгрузку/cleanup. Критерий: зафиксированный сценарий и вывод.
9. **Публикация** (ручные шаги вне кода): создать GitHub-репозиторий `mucklorna/opencode-model-schedule`, настроить Trusted Publisher на npmjs.com для workflow `publish.yml`, закоммитить, merge release-please PR → тег `v*` → workflow. Перед публикацией: `npm pack` + установка tgz в чистую директорию (`bun add ./opencode-model-schedule-x.y.z.tgz`) и прогон из установленного пакета (docs: «test the installed package, not only a workspace-linked copy»).

## Дистрибуция

Каналы работают с одним пакетом:

1. npm — основной: `@mucklorna/opencode-model-schedule`, подключение строкой или объектом с `options`; версия пинится (`@mucklorna/opencode-model-schedule@1.2.1`).
2. GitHub — `github:mucklorna/opencode-model-schedule` или git+https; тег = версия; канал для ранних версий и anti-npm.
3. Локальная папка — dev-цикл: `./opencode-model-schedule` или абсолютный путь; правки подхватываются на лету.

Требования пакета: `exports "." → ./src/index.ts`, `files: ["src", …]`, зависимость `@opencode/plugin ^2.6.7`. Сборки НЕТ: OpenCode грузит `.ts` напрямую (Bun-хост). CI: тесты + typecheck + publish. Semver: формат правил — пользовательский контракт; ломающие изменения формата = major. CHANGELOG обязателен.

## Риски / ограничения

- Nager.Date по CN неполон (6 дат вместо календаря Госсовета, включая рабочие «переносы») → `when.holidays.dates/file`; fail-safe если данных нет.
- `fs.watch` на Windows дублирует события и теряет rename → debounce 500 мс, watch каталога, heartbeat-fallback, last-known-good.
- Смена дефолта видна только сессиям без явного выбора модели; живые сессии не переключаются (`switchActive` — отдельная фаза; `experimental.model.resolve` — экспериментальный и только свой провайдер).
- `variant` не применяется (API `editor.default.set` его не принимает); не обещать в README.
- Трансформации реестра должны быть дешёвыми: сеть только в фоновом refetch, transform читает снапшот.
- DST-переходы в `tz` правила: `zonedWallToUtc` в два прохода + тесты; окна в пропущенный/повторённый час трактуются как стеночное время (задокументировать).
- `setTimeout` ограничен ~24.8 сутками; планировщик перевзводится каждые 12 ч + heartbeat.
- Время в пути: смена таймслота по таймеру точная; если процесс спал — heartbeat догонит в пределах `intervalMinutes`.
- Часовой пояс правил задаётся явно (UTC в примере) — не полагаться на локальную зону машины.

## Текущее состояние (29.12.2026)

- Версия: `1.2.1` (`package.json`, `.release-please-manifest.json`, `gui/plugin.toml`; GUI-контракт 1.22). npm `latest` — `1.2.1`; GitHub Releases: `v1.2.1` (latest) и `v1.2.0`; теги: `v1.0.0`, `v1.0.1`, `v1.1.0`, `v1.2.0`, `v1.2.1`.
- Проверки: `bun test` — 185 тестов, покрытие ~98.35% строк / ~97.89% функций (порог `lines = 0.9, functions = 0.9` проверяется по каждому файлу; `scripts/**` исключён); `bun run check` зелёный; `bun test --coverage` — exit 0. CI (Linux + Windows), CodeQL и workflows-lint зелёные, открытых PR и лишних веток нет.
- Безопасность: Dependency Graph и Dependabot alerts включены (`PUT /repos/.../vulnerability-alerts`), `dependency-review` в PR работает (compare возвращает `[]`). CodeQL alert #1 (`js/incomplete-url-substring-sanitization` в `test/holidays.test.ts`) исправлен в `eaae59d` сравнением `new URL(...).hostname`; PR #7 / ветка `alert-autofix-1` закрыты и удалены.
- История и релизы: `main` переписан (force-push) — старый docs-коммит со скриншотами удалён из `main` и тегов; `v1.2.0` и GitHub Release пересозданы на чистой истории, затем выпущен `1.2.1`. Старые SHA могут оставаться в кэше GitHub API (purge — через GitHub Support).
- npm: старый tarball `1.2.0` ещё доступен в реестре и требует ручного `npm unpublish` с 2FA; `latest` уже `1.2.1`.
- Документация: в README есть раздел Screenshots (`docs/screenshots/` — 4 состояния GUI), пример TUI `/schedule` и установка из консоли (`opencode plugin add @mucklorna/opencode-model-schedule`); `AGENTS.md` содержит правила и ссылки на память проекта.

## Открытые ручные шаги

- `npm unpublish @mucklorna/opencode-model-schedule@1.2.0 --force` — требует 2FA; после этого в npm останется только актуальная `1.2.1`.
- При необходимости — запросить в GitHub Support purge старых SHA после переписывания истории.
- По желанию — поднять порог покрытия выше 90% после стабилизации.

Выполнено: GitHub-репозиторий `mucklorna/opencode-model-schedule` создан; npm Trusted Publisher для `publish.yml` настроен; выпущены версии `1.0.0`, `1.0.1`, `1.1.0`, `1.2.0` (пересоздан) и `1.2.1`.