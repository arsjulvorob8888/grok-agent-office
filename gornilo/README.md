# Горнило

Рабочий генератор идей. Кремль это не трогает. Страница `/` — HUD v17 на живых данных, `/simple` — простой вид, `/theory` — теория.

Пока на сервере нет ключа нейросети, цикл считает **внешний мозг**: агент забирает пакет и возвращает готовые идеи. Схема и пример — в [BRAIN.md](BRAIN.md). Если позже задать `LLM_*`, тот же сервер умеет считать цикл сам.

## Локально

Нужен Node.js 18 или новее.

```bash
GORNILO_TOKEN='длинный-секрет' node gornilo/server.js
```

Слушает `0.0.0.0` и порт `PORT`, по умолчанию `8787`.

```bash
curl -sS http://127.0.0.1:8787/health
curl -sS http://127.0.0.1:8787/api/state
curl -sS http://127.0.0.1:8787/api/brain/next -H "Authorization: Bearer длинный-секрет"
curl -sS -X POST http://127.0.0.1:8787/api/pitch/ID/slag \
  -H "Authorization: Bearer длинный-секрет" \
  -H "Content-Type: application/json" \
  -d '{"reason":"Полная причина: идея не даёт хозяину первого шага."}'
curl -sS -X PATCH http://127.0.0.1:8787/api/pitch/ID \
  -H "Authorization: Bearer длинный-секрет" \
  -H "Content-Type: application/json" \
  -d '{"projects":"Только DevOps","scores":{"novelty":3,"usefulness":4,"feasibility":4,"fit":5,"firstStep":4}}'
```

Проверка:

```bash
npm test --prefix gornilo
```

Без `GORNILO_TOKEN` страница и пульс открываются, запись и мозг отвечают `503`. Без `LLM_API_KEY` в состоянии написано «нет ключа нейросети», процесс не падает.

## Переменные

Их задаёт хозяин на Render. В репозитории значений нет.

| Переменная | Обязательна | Смысл |
| --- | --- | --- |
| `GORNILO_TOKEN` | для записи и мозга | Ключ хозяина. Заголовок `Authorization: Bearer …`. Вводит один раз на странице, браузер помнит его сам. |
| `DATABASE_URL` | нет | Postgres или Neon. Таблица `gornilo_doc` создаётся при старте. |
| `GORNILO_DATA_FILE` | нет | Путь JSON-файла, если базы нет. По умолчанию `gornilo/data/state.json`. |
| `LLM_BASE_URL` | нет | Корень OpenAI-совместимого API, обычно с `/v1`. |
| `LLM_API_KEY` | нет | Ключ этой нейросети. Пусто — работает внешний мозг. |
| `LLM_MODEL` | нет | Модель внутреннего цикла. |
| `LLM_JUDGE_MODEL` | нет | Отдельная модель судьи. Если пусто, берётся `LLM_MODEL`. |
| `LLM_MAX_CALLS_PER_CYCLE` | нет | Потолок вызовов внутреннего цикла. По умолчанию 6. |
| `LLM_MAX_TOKENS` | нет | Потолок ответа одного вызова. По умолчанию 800. |
| `GORNILO_CYCLE_MS` | нет | Пауза внутреннего цикла, когда ключ задан. По умолчанию 45 минут, не меньше 60 секунд. |
| `BRAIN_SCHEDULE` | нет | Часы внешнего мозга по Москве через запятую. По умолчанию `9,11,13,15,17,19,21,23`. |
| `BRAIN_WEBHOOK_URL` | нет | HTTPS-адрес, который будит внешний мозг сразу при заявке. |
| `BRAIN_WEBHOOK_SIGNING_SECRET` | нет | Ключ HMAC-SHA256. Строка используется как есть, без hex-декодирования. Заголовок `X-Gornilo-Signature`. |
| `BRAIN_WEBHOOK_SECRET` | нет | Старый Bearer. Действует, только если подпись не задана. |
| `PORT` | на Render да | Порт. Render подставляет сам. |

## Хранилище

С `DATABASE_URL` очередь, лестница, заметки и журнал лежат в Postgres. Без неё — один JSON-файл. Диск бесплатного Render стирается при перезапуске, засыпании и новом деплое, поэтому без базы решения пропадут. Об этом написано в `GET /api/state`, поле `note`.

## API

Чтение без ключа: `GET /`, `GET /theory`, `GET /live.js`, `GET /health`, `GET /api/state`, `GET /api/settings`, `GET /api/events` (SSE, событие `pipeline`).

Запись и мозг — только с `Authorization: Bearer`:

- `PUT /api/settings`
- `POST /api/notes` `{ "text" }`
- `DELETE /api/notes/:id`
- `PUT /api/settings` — в том числе `settings.enabled` (Горнило включено) и `settings.pauseMinutes` (по умолчанию `0`: следующий цикл сразу после результата). В `GET /api/state` есть `settings.enabled`, `settings.pauseMinutes` и `nextCycleAt`.
- `POST /api/folders/:status/clear` `{ "confirm": true }` — убрать все идеи папки `queue`, `ready`, `puzzle`, `rework`, `later` или `slag` в архив. Не удаляет. В `corrections` и в журнал пишется, что хозяину эти идеи не нужны. `POST /api/folders/:status/restore` `{ "ids" }` возвращает их на место.
- `POST /api/decisions` `{ "id", "decision", "comment", "why" }` — decision: `queue`, `ready`, `puzzle`, `later`, `rework`, `slag`, `archive`. Это решение хозяина, `decidedBy` становится `owner`. Для `rework` и `slag` нужна пометка. Можно вернуть идею из Шлака. Если идея была разложена мозгом, перенос пишет `corrections[]`: `{ pitchId, title, from, to, comment, at }`. `why` — необязательное «почему?», одна строка. Последние 50 поправок есть в `GET /api/state`, в `GET /api/brain/next` и в теле вебхука цикла.
- `POST /api/pitch/:id/slag` `{ "reason" }` — мозг переносит идею в шлак с причиной. Не удаляет и не пишет решение хозяина. Идеи в `ready`, `puzzle` и `later` отвечают `409`.
- `PATCH /api/pitch/:id` — правка питча: `title`, `essence`, `task`, `analysis`, `pros`, `cons`, `projects`, `firstStep`, `links`, `scores`. В журнал и SSE пишется старое и новое. Статус и решение хозяина не меняются.
- `POST /api/cycle` — внутренний цикл, если ключ нейросети есть; иначе короткая отметка, что цикл делает внешний мозг
- `GET /api/brain/next` — пакет на один цикл
- `POST /api/brain/result` — результат цикла
- `POST /api/auth/check` `{ "token" }` — страница так проверяет ключ

`GET /health` по-прежнему `{ ok, uptime, startedAt, lastTick, ticks, queue }`. `queue` — сколько идей ждут решения.

Решения хозяина: Оставить → Готовые, Пазл, Отложить, Переделать, Отказ → Архив. Архив в ответах больше не показывается, но его названия уходят внешнему мозгу, чтобы не повторяться. Пазлы, Отложенные и Переделать возвращаются в следующий пакет.

Контракт страницы — `gornilo/public/live.js`, объект `GorniloLive.createClient`. Новый файл витрины можно подключить к тем же методам.

## Как прогнать цикл внешним мозгом

1. Задать `GORNILO_TOKEN` на Render и открыть страницу, ввести ключ.
2. Включить нужные входы и фокус лестницы.
3. `GET /api/brain/next` с Bearer.
4. Собрать зёрна, скрестить их с `focused`, отсеять по пяти оценкам с полной причиной, отредактировать питчи.
5. `POST /api/brain/result` с тем же `cycleId`. Форма — в [BRAIN.md](BRAIN.md).
6. На странице лента проиграет этапы, в очереди появятся питчи. Клавиши `1`–`5` и `N`.

Внутренний цикл, когда ключ нейросети задан: кнопка «Запустить цикл» или `POST /api/cycle`. Сам по себе он повторяется раз в `GORNILO_CYCLE_MS`.

## Render

Сервис `gornilo`, план free, `rootDir: gornilo`, старт `node server.js`, проверка `/health`. Адрес: `https://gornilo.onrender.com`.

Сторож `.github/workflows/gornilo-keepalive.yml` бьёт в `/health` каждые 10 минут. Если переменная `GORNILO_URL` пуста, берётся `https://gornilo.onrender.com`.

На workspace 750 бесплатных часов в месяц. Один неспящий сервис — около 744 часов, часы общие на все free-сервисы. Бесплатный инстанс засыпает примерно через 15 минут тишины, и пока он спит, свой цикл не стартует. Сторож каждые 10 минут не даёт ему уснуть. План сервиса из-за этого не менялся. Если сторож перестанет ходить, циклы возобновятся после следующего запроса. Неспящий инстанс на платном плане это снимает.

Пока `settings.enabled` истинно и нет идущего цикла, сервер сам шлёт тот же подписанный вебхук, что кнопка «Запустить цикл». После успешного результата следующий цикл стартует сразу. Если вебхук не ответил или результат не пришёл за 20 минут, повтор через минуту. Три ошибки подряд выключают Горнило и пишут причину в `cycle.autoStop`.

Секреты в код не класть. `GORNILO_TOKEN` и ключи нейросети вносятся в панели Render.
