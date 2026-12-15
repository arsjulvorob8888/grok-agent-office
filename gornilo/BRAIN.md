# Внешний мозг Горнила

Если на сервере нет `LLM_API_KEY`, цикл считает внешний агент. Он забирает пакет, думает у себя и возвращает один JSON. Сервер проверяет ссылки, выкидывает повторы, раскладывает шлак и очередь и проигрывает этапы в живую ленту.

Заголовок на оба запроса: `Authorization: Bearer <GORNILO_TOKEN>`.

Сначала `GET /api/brain/next`. Потом один `POST /api/brain/result` с тем же `cycleId`. Повтор того же пакета отвечает `409`.

Кнопка «Запустить цикл» без ключа нейросети оставляет заявку (`cycle.requestedAt`). Если задан `BRAIN_WEBHOOK_URL` (только https) и секрет, сервер сразу делает `POST` на этот адрес. Тело одно и то же: `{"event":"gornilo.cycle_requested","requestedAt","queue"}`, и подписывается именно эта строка `JSON.stringify`.

Подпись, если задан `BRAIN_WEBHOOK_SIGNING_SECRET`: ключ HMAC — сама строка секрета, без перевода из hex. `t` — unix-секунды, `sig = hex(HMAC-SHA256(secret, t + "." + body))`, заголовок `X-Gornilo-Signature: t=<t>,v1=<sig>`. Заголовка `Authorization` нет.

Если задан только старый `BRAIN_WEBHOOK_SECRET`, остаётся `Authorization: Bearer`. Таймаут 10 секунд и один повтор. Пока заявка висит, повторный вызов не чаще раза в 5 минут. Секрет в `/api/state` не входит: `brainWebhook` равен `true`, если есть адрес и любой из секретов.

Успешные `GET /api/brain/next` и `POST /api/brain/result` снимают заявку и «мозг думает». Часы запасного запуска задаёт `BRAIN_SCHEDULE` (по умолчанию 9, 11, 13, 15, 17, 19, 21, 23 МСК). Если вебхук не ответил, хозяин видит заявку и ближайший час по этому расписанию.

## GET /api/brain/next

Ответ `200`:

| Поле | Смысл |
| --- | --- |
| `mode` | всегда `external` |
| `cycleId` | вернуть его в результате |
| `diversity` | `close`, `mixed` или `incompatible` |
| `diversityLabel` | близкие / смешанные / несовместимые |
| `focus` | `{ mode, ids }`. mode: `all`, `several`, `one`, `topic`, `task`, `mini` |
| `ladder` | вся лестница: `{ id, title, kind }` |
| `focused` | пункты, которые сейчас в фокусе. Скрещивать только с ними |
| `inputs` | включённые входы |
| `inputs[].items` | свежие материалы: `title`, `url`, `summary`, `source` |
| `inputs[].errors` | какие ленты не открылись |
| `loopBack` | Пазлы, Отложенные и Переделать: `folder`, `folderLabel`, `title`, `essence`, `comment`, `links` |
| `taste` | последние решения хозяина |
| `tasteText` | тот же вкус одной строкой для промпта |
| `knownTitles` | названия живых и архивных идей. Близкие к ним не присылать |

Входы не сужаются лестницей. Лестница действует только на скрещивание.

## POST /api/brain/result

Тело — один объект. Все пять полей — массивы. Пустой массив допустим.

```json
{
  "cycleId": "из пакета",
  "grains": [
    {
      "inputId": "science",
      "title": "Зерно",
      "spark": "одна сырая мысль",
      "sourceUrls": ["https://example.com/alpha"]
    }
  ],
  "crossings": [
    {
      "title": "Название скрещения",
      "spark": "как зёрна сошлись",
      "ladderId": "devops",
      "parents": ["Зерно"],
      "sourceUrls": ["https://example.com/alpha"]
    }
  ],
  "verdicts": [
    {
      "title": "Название скрещения",
      "verdict": "pass",
      "scores": {
        "novelty": 4,
        "usefulness": 5,
        "feasibility": 4,
        "fit": 4,
        "firstStep": 5
      },
      "reason": "Полный письменный разбор. Для slag и rework не короче 20 знаков."
    }
  ],
  "editor": [
    {
      "title": "Название скрещения",
      "before": "черновик до правки",
      "after": "человеческая формулировка"
    }
  ],
  "pitches": [
    {
      "title": "Название для хозяина",
      "essence": "суть простыми словами",
      "task": "какую задачу лестницы это закрывает",
      "analysis": "короткий разбор",
      "pros": "плюсы",
      "cons": "минусы",
      "projects": "где применить в его делах",
      "firstStep": "одно действие на сегодня",
      "links": [{ "title": "Статья", "url": "https://example.com/alpha" }],
      "ladderId": "devops",
      "inputs": ["science"]
    }
  ]
}
```

Правила сервера:

- `verdict`: `pass`, `slag` или `rework`.
- Оценки — целые от 1 до 5: новизна `novelty`, польза `usefulness`, выполнимость `feasibility`, соответствие профилю `fit`, ясность первого шага `firstStep`.
- `slag` попадает в Шлак вместе с полной `reason` и больше не предлагается хозяину как решение.
- `rework` попадает в Переделать и вернётся в `loopBack` следующего пакета.
- `pitches` с названием, которое отсев пометил как `slag` или `rework`, в очередь не идут.
- Остальные питчи становятся очередью решений. У питча обязательны `title` и `essence`.
- Ссылка принимается, только если её `url` был в `items` или `loopBack` этого пакета. Остальные ссылки отбрасываются.
- Близкий повтор уже сохранённой, архивной или только что записанной идеи отбрасывается.
- После записи сервер шлёт в `GET /api/events` события `cycle`, `grain`, `cross`, `judge`, `editor`, `novelty`, `queue`, `done`. Лента на странице оживает от них.

Ответ: `{ ok, queued, slag, rework, dropped, warnings }`.

Отказ хозяина (`archive`) в пакете виден только как название в `knownTitles` и как строка вкуса «Отказ». Сама карточка наружу больше не отдаётся.
