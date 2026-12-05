/* Общие выборки ленты. Один массив из /api/state, без второй копии:
   и общий журнал, и панель агента смотрят сюда. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.OfficeFeed = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const RECENT_CLOSED_MS = 7 * 24 * 60 * 60 * 1000;

  function moscowParts(iso) {
    const date = new Date(iso || '');
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Moscow',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const pick = (type) => {
      const part = parts.find((item) => item.type === type);
      return part ? part.value : '';
    };
    let hour = pick('hour');
    const minute = pick('minute');
    if (hour === '24') hour = '00';
    if (!hour || !minute) return null;
    return { hour, minute, date };
  }

  function moscowClock(iso) {
    const parts = moscowParts(iso);
    return parts ? `${parts.hour}:${parts.minute}` : '';
  }

  // Лента: часы Europe/Moscow и пометка пояса. Старше суток — ещё день.
  function formatClockMsk(iso, now = Date.now()) {
    const parts = moscowParts(iso);
    if (!parts) return '';
    const clock = `${parts.hour}:${parts.minute} МСК`;
    if (now - parts.date.getTime() <= 864e5) return clock;
    const day = new Intl.DateTimeFormat('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: 'numeric',
      month: 'short',
    }).format(parts.date);
    return `${clock} · ${day}`;
  }

  function formatDateTimeMsk(iso) {
    const parts = moscowParts(iso);
    if (!parts) return '';
    const day = new Intl.DateTimeFormat('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: 'numeric',
      month: 'short',
    }).format(parts.date);
    return `${day}, ${parts.hour}:${parts.minute} МСК`;
  }

  // «Процессы»: старт в МСК и подписанная длительность, не ч:мм:сс без подписи.
  function formatProcessStamp(iso, now = Date.now()) {
    const clock = moscowClock(iso);
    if (!clock) return '';
    const start = Date.parse(iso);
    const sec = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
    const hours = Math.floor(sec / 3600);
    const minutes = Math.floor((sec % 3600) / 60);
    let dur = 'меньше минуты';
    if (hours > 0) dur = `${hours} ч ${minutes} мин`;
    else if (minutes > 0) dur = `${minutes} мин`;
    return `с ${clock} МСК · ${dur}`;
  }

  const ROUTE_LABEL = {
    agent: 'Свой вебхук агента',
    putin: 'Через Путина',
    env: 'Адрес из окружения',
    none: 'Нет маршрута',
  };
  const ROUTE_ORDER = ['agent', 'putin', 'env', 'none'];

  function routeLabel(kind) {
    return ROUTE_LABEL[kind] || ROUTE_LABEL.none;
  }

  function routePhrase(kind) {
    return `Куда уйдёт приказ: ${routeLabel(kind)}`;
  }

  // Живая строка карточки. В журнале прошлый маршрут по-прежнему зовётся routeLabel.
  const AGENT_ADDRESS_PLAIN = 'Адрес, по которому сайт передаёт агенту ваши сообщения';

  function agentAddressPlain() {
    return AGENT_ADDRESS_PLAIN;
  }

  function cardRouteLine(agent) {
    const kind = agent && (agent.deliveryRoute === 'agent' || agent.deliveryRoute === 'putin' || agent.deliveryRoute === 'env' || agent.deliveryRoute === 'none')
      ? agent.deliveryRoute
      : 'none';
    if (kind !== 'agent') return routePhrase(kind);
    if (directCardTone(agent) === 'ok') return '';
    return AGENT_ADDRESS_PLAIN;
  }

  function cardRouteSummary(agents) {
    const list = (Array.isArray(agents) ? agents : []).filter(Boolean);
    if (!list.length) return routePhrase('none');
    const lines = [...new Set(list.map((agent) => cardRouteLine(agent)).filter(Boolean))];
    if (!lines.length) return '';
    if (lines.length === 1) return lines[0];
    return lines.join('. ');
  }

  function sentRoutePhrase(kind) {
    if (kind !== 'agent' && kind !== 'putin' && kind !== 'env') return '';
    return `Куда ушёл приказ: ${routeLabel(kind)}`;
  }

  // Журнал и история берут одну подпись. Доставленный outbox и 2xx — «Доставлено».
  function taskDeliveryLabel(task, extra) {
    const source = task || {};
    const more = extra || {};
    const outboxStatus = more.outboxStatus != null ? more.outboxStatus : source.outboxStatus;
    const forwardStatus = Object.prototype.hasOwnProperty.call(more, 'forwardStatus') ? more.forwardStatus : source.forwardStatus;
    const code = Number(forwardStatus);
    if (outboxStatus === 'delivered' && Number.isInteger(code) && code >= 200 && code < 300) return 'Доставлено';
    if (typeof source.deliveryLabel === 'string' && source.deliveryLabel) return source.deliveryLabel;
    const route = more.route != null ? more.route : source.deliveryRoute;
    const nextRetryAt = more.nextRetryAt != null ? more.nextRetryAt : source.nextRetryAt;
    if (outboxStatus) return deliveryCaption(forwardStatus, { route, nextRetryAt, outboxStatus });
    const known = route != null || nextRetryAt != null;
    return deliveryCaption(forwardStatus, known ? { route, nextRetryAt } : undefined);
  }

  function routeSummary(kinds) {
    const list = (Array.isArray(kinds) ? kinds : []).map((kind) => (ROUTE_LABEL[kind] ? kind : 'none'));
    if (!list.length) return routePhrase('none');
    const unique = [...new Set(list)];
    if (unique.length === 1) return routePhrase(unique[0]);
    const parts = ROUTE_ORDER.filter((kind) => list.includes(kind)).map((kind) => {
      const count = list.filter((item) => item === kind).length;
      return `${routeLabel(kind)} — ${count}`;
    });
    return `Куда уйдёт приказ: ${parts.join('. ')}`;
  }

  const PAUSE_LABEL = 'Агент на паузе — приказ не принят';

  // Получатель не принял приказ: рутина на паузе или адрес не найден.
  function agentOnPause(task) {
    if (!task) return false;
    if (task.outboxStatus === 'paused') return true;
    if (/агент на паузе/i.test(String(task.deliveryLabel || ''))) return true;
    const status = task.orderStatus || 'sent';
    if (status !== 'sent') return false;
    const code = Number(task.forwardStatus);
    return code === 400 || code === 404;
  }

  // Пустой код без маршрута — доставка не подключена. Маршрут есть, а кода ещё нет — ждёт отправки.
  // extra.route: agent | putin | env | none. Без extra поведение прежнее: пустой код = не подключена.
  // 400, 404 и outbox paused — «Агент на паузе». 2xx этому правилу не подчиняется.
  function deliveryCaption(forwardStatus, extra) {
    const code = Number(forwardStatus);
    if (Number.isInteger(code) && code >= 200 && code < 300) {
      return extra && extra.outboxStatus === 'delivered' ? 'Доставлено' : 'Отправлена';
    }
    if ((extra && extra.outboxStatus === 'paused') || code === 400 || code === 404) return PAUSE_LABEL;
    const routeKnown = !!(extra && Object.prototype.hasOwnProperty.call(extra, 'route'));
    const offline = !routeKnown || extra.route == null || extra.route === '' || extra.route === 'none';
    const empty = forwardStatus == null || forwardStatus === '';
    if (empty && offline) return 'В очереди, доставка не подключена';
    const next = extra && extra.nextRetryAt;
    if (next) {
      const clock = moscowClock(next);
      if (clock) return `Ошибка доставки, повтор в ${clock} МСК`;
    }
    if (empty) return 'В очереди, ждёт отправки';
    if (Number.isInteger(code)) return `Ошибка доставки ${code}`;
    return 'Ошибка доставки';
  }

  function taskExecutor(task) {
    return (task && (task.agentId || task.agent)) || '';
  }

  function indexTasks(tasks) {
    const byId = new Map();
    for (const task of tasks || []) {
      if (task && task.id) byId.set(task.id, task);
    }
    return byId;
  }

  function childrenOf(byId) {
    const map = new Map();
    for (const task of byId.values()) {
      if (!task.parentOrderId) continue;
      if (!map.has(task.parentOrderId)) map.set(task.parentOrderId, []);
      map.get(task.parentOrderId).push(task);
    }
    return map;
  }

  function asIndex(tasksOrIndex) {
    return tasksOrIndex instanceof Map ? tasksOrIndex : indexTasks(tasksOrIndex);
  }

  // Сам приказ, предки и потомки делегирования.
  function chainOf(task, byId, children) {
    const seen = new Set();
    const up = [];
    let cur = task;
    while (cur && cur.id && !seen.has(cur.id)) {
      seen.add(cur.id);
      up.push(cur);
      cur = cur.parentOrderId ? byId.get(cur.parentOrderId) : null;
    }
    up.reverse();
    const down = [];
    const queue = [...(children.get(task && task.id) || [])];
    while (queue.length) {
      const next = queue.shift();
      if (!next || !next.id || seen.has(next.id)) continue;
      seen.add(next.id);
      down.push(next);
      for (const child of children.get(next.id) || []) queue.push(child);
    }
    return up.concat(down);
  }

  function orderParticipantIds(task, tasksOrIndex, children) {
    const ids = new Set();
    if (!task) return ids;
    const byId = asIndex(tasksOrIndex);
    const kids = children || childrenOf(byId);
    for (const step of chainOf(task, byId, kids)) {
      if (step.fromAgentId && step.fromAgentId !== 'owner') ids.add(step.fromAgentId);
      const to = taskExecutor(step);
      if (to) ids.add(to);
    }
    return ids;
  }

  function seesOrder(task, tasks, agentId) {
    return orderParticipantIds(task, tasks).has(agentId);
  }

  function ordersForGeneral(tasks) {
    return (tasks || []).slice();
  }

  function journalSettled(task) {
    if (!task || task.orderStatus === 'cancelled') return false;
    const label = taskBadge(task)[1];
    return label === 'Доставлено' || label === 'Выполнена';
  }

  function isServicePing(item) {
    if (!item) return false;
    if (item.servicePing === true) return true;
    const id = String(item.id || '');
    const taskId = String(item.taskId || '');
    return id.startsWith('ping-') || taskId.startsWith('ping-');
  }

  // Доставка уже случилась: ответ 2xx, строка outbox или подпись «Доставлено».
  function orderHandedOff(task) {
    if (!task) return false;
    if (task.outboxStatus === 'delivered' || task.deliveryLabel === 'Доставлено') return true;
    return orderDelivered(task);
  }

  // Один предикат для журнала, стрелок и счётчика. «Доставлено» и «Выполнена»
  // сразу не открыты, без суток. Ответ на уже доставленное тоже закрывает.
  function isOpenOrder(task, now = Date.now()) {
    void now;
    if (!task || isServicePing(task) || task.orderStatus === 'cancelled') return false;
    if (journalSettled(task)) return false;
    if (task.answeredAt && orderHandedOff(task)) return false;
    return true;
  }

  // Сообщение владельца в свой вебхук агента. Это не приказ Путина.
  function isDirectOwnerMessage(task) {
    if (!task || task.sentRoute !== 'agent') return false;
    const from = task.fromAgentId;
    return !from || from === 'owner';
  }

  function journalSplit(tasks, now = Date.now()) {
    const active = [];
    const delivered = [];
    const cancelled = [];
    const clock = Number.isFinite(now) ? now : Date.now();
    for (const task of tasks || []) {
      if (!task || isServicePing(task)) continue;
      if (task.orderStatus === 'cancelled') {
        cancelled.push(task);
        continue;
      }
      if (isOpenOrder(task, clock)) active.push(task);
      else delivered.push(task);
    }
    return {
      active,
      delivered,
      cancelled,
      badge: active.length,
      empty: active.length ? '' : 'Всё доставлено',
    };
  }

  // Журнал слева: бейдж и карточки — один набор. Тестовый текст не в активных
  // и не в «Доставленных». Отменённые остаются в свёрнутом блоке, в бейдж не входят.
  function visibleJournal(tasks, now) {
    const split = journalSplit(tasks, now);
    const active = split.active.filter((task) => !silentTask(task));
    const delivered = (split.delivered || []).filter((task) => !silentTask(task));
    return {
      active,
      delivered,
      cancelled: split.cancelled,
      total: active.length,
      empty: active.length ? '' : (split.empty || 'Всё доставлено'),
    };
  }

  function ordersForAgent(tasks, agentId) {
    const byId = indexTasks(tasks);
    const children = childrenOf(byId);
    return (tasks || []).filter((task) => !isServicePing(task) && orderParticipantIds(task, byId, children).has(agentId));
  }

  // out — агент отправитель (→), in — исполнитель (←), both — и то и другое.
  function orderDirection(task, agentId, tasks) {
    if (!task || !agentId) return '';
    const outgoing = task.fromAgentId === agentId;
    const incoming = taskExecutor(task) === agentId;
    if (outgoing && incoming) return 'both';
    if (outgoing) return 'out';
    if (incoming) return 'in';
    const byId = asIndex(tasks);
    const children = childrenOf(byId);
    const seen = new Set([task.id]);
    let cur = task.parentOrderId ? byId.get(task.parentOrderId) : null;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.fromAgentId === agentId) return 'out';
      if (taskExecutor(cur) === agentId) return 'in';
      cur = cur.parentOrderId ? byId.get(cur.parentOrderId) : null;
    }
    const queue = [...(children.get(task.id) || [])];
    while (queue.length) {
      const next = queue.shift();
      if (!next || seen.has(next.id)) continue;
      seen.add(next.id);
      if (taskExecutor(next) === agentId) return 'in';
      if (next.fromAgentId === agentId) return 'out';
      for (const child of children.get(next.id) || []) queue.push(child);
    }
    return '';
  }

  function pushAgent(ids, id) {
    if (id && id !== 'owner') ids.add(id);
  }

  function messageParticipantIds(message, tasksOrIndex) {
    const ids = new Set();
    if (!message) return ids;
    pushAgent(ids, message.agentId);
    pushAgent(ids, message.fromAgentId);
    pushAgent(ids, message.toAgentId);
    const lists = [message.toAgentIds, message.addressedTo];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const id of list) pushAgent(ids, id);
    }
    if (message.taskId) {
      const byId = asIndex(tasksOrIndex);
      const task = byId.get(message.taskId);
      if (task) {
        pushAgent(ids, task.fromAgentId);
        pushAgent(ids, taskExecutor(task));
      }
    }
    return ids;
  }

  function seesMessage(message, tasks, agentId) {
    return messageParticipantIds(message, tasks).has(agentId);
  }

  function messagesForGeneral(messages) {
    return (messages || []).filter((message) => !isServicePing(message));
  }

  function messagesForAgent(messages, tasks, agentId) {
    const byId = indexTasks(tasks);
    return (messages || []).filter((message) => !isServicePing(message) && messageParticipantIds(message, byId).has(agentId));
  }

  function isStatusMark(message) {
    if (!message) return false;
    if (message.source === 'live') return true;
    return /отметился\s*:/i.test(String(message.text || ''));
  }

  // Плашка «Приказ: … → …» в переписке. У задачи владельца реплика уже
  // подписана «Вы», отдельная плашка с «Путин →» была бы неправдой.
  // Настоящий приказ Путина (fromAgentId не owner) плашку сохраняет.
  // Подпись маршрута «Вы →» — только isDirectOwnerMessage, здесь её не дублируем.
  function ownerDirectPlaque(message, tasks) {
    if (!message || message.role !== 'system') return false;
    if (!String(message.text || '').startsWith('Приказ:')) return false;
    const id = message.taskId;
    if (!id) return false;
    const task = (tasks || []).find((item) => item && item.id === id);
    if (!task) return false;
    const from = task.fromAgentId;
    return !from || from === 'owner';
  }

  // Переписка: разговор с владельцем и ответы агента. Отметки статуса и тихие задачи — нет.
  function correspondenceMessages(messages, tasks, agentId) {
    const byId = indexTasks(tasks);
    return messagesForAgent(messages, tasks, agentId).filter((message) => {
      if (!message || isStatusMark(message)) return false;
      if (String(message.text || '').trim().toLowerCase() === 'тест') return false;
      const task = message.taskId ? byId.get(message.taskId) : null;
      return !(task && silentTask(task));
    });
  }

  function isOpenNeed(need) {
    return !!(need && need.id && !need.closedAt);
  }

  // Та же закрытость, что прячет пункт из «Нужно от вас»: поле closedAt.
  function needClosedLabel(need) {
    if (!need || isOpenNeed(need)) return '';
    const resolved = need.status === 'resolved' || need.answerStatus === 'resolved';
    const word = resolved ? 'Решена' : 'Закрыта';
    const when = formatDateTimeMsk(need.closedAt);
    return when ? `${word} · ${when}` : word;
  }

  function isRecentClosed(need, now) {
    if (!need || !need.closedAt) return false;
    const closed = Date.parse(need.closedAt);
    if (Number.isNaN(closed)) return false;
    const at = now == null ? Date.now() : now;
    return at >= closed && at - closed <= RECENT_CLOSED_MS;
  }

  function isTestNeed(need) {
    return !!(need && (need.kind === 'test' || need.id === 'need-test-qa' || need.id === 'need-test-question'));
  }

  function needsForGeneral(needs) {
    return (needs || []).filter((need) => isOpenNeed(need) && !isTestNeed(need));
  }

  function testNeeds(needs) {
    return (needs || []).filter((need) => isTestNeed(need) && isOpenNeed(need));
  }

  function needAudience(need) {
    const ids = new Set();
    if (!need) return ids;
    if (need.fromAgentId) ids.add(need.fromAgentId);
    if (Array.isArray(need.participants)) {
      for (const id of need.participants) {
        if (typeof id === 'string' && id.trim()) ids.add(id.trim());
      }
    }
    return ids;
  }

  function needsForAgent(needs, agentId) {
    return (needs || []).filter((need) => need && !isTestNeed(need) && needAudience(need).has(agentId) && isOpenNeed(need));
  }

  // Один список для значка и для блока «Ждёт от вас»: чужие id не удваивают пункт.
  function needsForIds(needs, ids) {
    const seen = new Set();
    const list = [];
    for (const id of ids || []) {
      for (const need of needsForAgent(needs, id)) {
        if (!need || seen.has(need.id)) continue;
        seen.add(need.id);
        list.push(need);
      }
    }
    return list;
  }

  function openNeedsForAgent(needs, agentId) {
    return (needs || []).filter((need) => need && !isTestNeed(need) && needAudience(need).has(agentId) && isOpenNeed(need));
  }

  function openNeedCount(needs, agentId) {
    return openNeedsForAgent(needs, agentId).length;
  }

  // Срочность для окраски. Просроченный пункт больше не считается срочным.
  function needUrgencyView(need) {
    if (!need || need.closedAt) return 'closed';
    if (need.stale) return 'stale';
    if (need.urgency === 'low' || need.urgency === 'normal' || need.urgency === 'high') return need.urgency;
    return 'normal';
  }

  const OPEN_ORDER = new Set(['sent', 'accepted', 'in_progress']);

  function orderDelivered(task) {
    const code = Number(task && task.forwardStatus);
    return Number.isInteger(code) && code >= 200 && code < 300;
  }

  function agentAnswered(task, messages) {
    if (!task || !task.id) return false;
    if (task.answeredAt) return true;
    return (messages || []).some((message) => message && message.role === 'agent' && message.taskId === task.id);
  }

  function storedNeedAnswer(need) {
    if (!need || need.answer == null) return '';
    return String(need.answer).trim();
  }

  function linkedAnswerTasks(need, tasks) {
    const id = need && need.id;
    const prefix = need && need.what ? `Ответ Арсения на «${need.what}»` : '';
    return (tasks || []).filter((task) => {
      if (!task) return false;
      if (id && task.needId === id) return true;
      return !!(prefix && String(task.text || '').startsWith(prefix));
    });
  }

  function taskAnswerText(need, task) {
    const raw = String(task && task.text || '').trim();
    const prefix = need && need.what ? `Ответ Арсения на «${need.what}»: ` : '';
    if (prefix && raw.startsWith(prefix)) return raw.slice(prefix.length).trim();
    const mark = raw.indexOf('»: ');
    if (raw.startsWith('Ответ Арсения на «') && mark >= 0) return raw.slice(mark + 3).trim();
    return raw;
  }

  function taskDelivered(task) {
    return !!(task && (orderDelivered(task) || task.outboxStatus === 'delivered'));
  }

  function answerDeliveryCaption(need, tasks, outbox) {
    if (!need) return null;
    const own = storedNeedAnswer(need);
    const linked = linkedAnswerTasks(need, tasks);
    const delivered = linked.filter(taskDelivered);
    const boxDelivered = (outbox || []).some((entry) => {
      if (!entry || entry.status !== 'delivered' || !entry.payload || entry.payload.needId !== need.id) return false;
      if (entry.payload.type && entry.payload.type !== 'answer') return false;
      const code = Number(entry.lastStatus);
      if (Number.isInteger(code) && code >= 200 && code < 300) return true;
      const task = (tasks || []).find((row) => row && row.id === entry.taskId);
      return taskDelivered(task);
    });
    if (own && (delivered.length || boxDelivered)) return 'Ответ получен агентом';
    if (own) return 'Сохранён, ещё не доставлен';
    if (delivered.length) return 'Ваш ответ доставлен агенту';
    if (linked.length) return 'Сохранён, ещё не доставлен';
    return null;
  }

  function ruCount(n, one, few, many) {
    const value = Math.abs(Math.trunc(Number(n) || 0));
    const n10 = value % 10;
    const n100 = value % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
    return many;
  }

  function silentTask(task) {
    const rules = typeof TaskRules !== 'undefined' ? TaskRules : null;
    if (rules && typeof rules.isSilentTask === 'function') return rules.isSilentTask(task);
    if (!task) return false;
    if (task.orderStatus === 'cancelled') return true;
    const status = String(task.status || '').trim().toLowerCase();
    if (status === 'отменён' || status === 'отменен' || status === 'cancelled') return true;
    return String(task.text || '').trim().toLowerCase() === 'тест';
  }

  // Спокойная подпись, не реплика агента. Пустая строка — ждать нечего.
  function replyWaitCaption(tasks, messages, agentId) {
    const open = (tasks || []).filter((task) => {
      if (!task) return false;
      const status = task.orderStatus || 'sent';
      if (status === 'done' || status === 'cancelled' || status === 'failed') return false;
      if (task.status === 'выполнена' || task.status === 'отменён') return false;
      if (agentAnswered(task, messages)) return false;
      return (task.agentId || task.agent) === agentId;
    });
    if (!open.length) return '';
    const delivered = (task) => orderDelivered(task) || task.outboxStatus === 'delivered';
    if (open.some((task) => !delivered(task))) return 'Агенту ещё не доставлено';
    return 'Доставлено агенту, ответа пока нет';
  }

  const PROCESS_HOUR_MS = 60 * 60 * 1000;
  // То же окно, что STATUS_HOLD_MS в lib/activity.js. Ровно 15 минут уже не свежо.
  const PROCESS_HOLD_MS = 15 * 60 * 1000;

  function pickedUp(task) {
    const status = task && (task.orderStatus || 'sent');
    return status === 'accepted' || status === 'in_progress';
  }

  function latestMs(values) {
    let best = NaN;
    for (const value of values) {
      const t = typeof value === 'number' ? value : Date.parse(value || '');
      if (!Number.isFinite(t)) continue;
      if (!Number.isFinite(best) || t > best) best = t;
    }
    return best;
  }

  function freshAge(ms, now, holdMs) {
    if (!Number.isFinite(ms)) return false;
    const age = now - ms;
    if (age < 0) return true;
    return age < holdMs;
  }

  function agentById(agents, id) {
    if (!id) return null;
    return (agents || []).find((agent) => agent && agent.id === id) || null;
  }

  function assigneeFresh(agent, now, holdMs) {
    if (!agent) return false;
    const live = agent.live;
    if (live && live.status === 'working') {
      const until = Date.parse(live.until || '');
      if (Number.isFinite(until) && now < until) return true;
    }
    return freshAge(latestMs([agent.lastSeenAt, agent.doingSince, agent.lastStatusAt, agent.lastDashboardAt]), now, holdMs);
  }

  function orderTouchMs(task) {
    const hist = Array.isArray(task && task.history) ? task.history : [];
    const marks = [];
    for (const entry of hist) {
      if (!entry || (entry.status !== 'accepted' && entry.status !== 'in_progress')) continue;
      marks.push(entry.at);
    }
    const fromHistory = latestMs(marks);
    if (Number.isFinite(fromHistory)) return fromHistory;
    if (!pickedUp(task)) return NaN;
    return Date.parse((task && task.createdAt) || '');
  }

  function isLiveProcess(task, agents, now, holdMs) {
    const windowMs = Number.isFinite(holdMs) ? holdMs : PROCESS_HOLD_MS;
    const at = Number.isFinite(now) ? now : Date.now();
    if (!task || !pickedUp(task)) return false;
    if (freshAge(orderTouchMs(task), at, windowMs)) return true;
    return assigneeFresh(agentById(agents, task.agentId || task.agent), at, windowMs);
  }

  function routineShown(routine, agents, now, holdMs) {
    if (!routine || !routine.active || routine.finishedAt) return false;
    const windowMs = Number.isFinite(holdMs) ? holdMs : PROCESS_HOLD_MS;
    const at = Number.isFinite(now) ? now : Date.now();
    const started = Date.parse(routine.startedAt || '');
    if (freshAge(started, at, windowMs)) return true;
    return assigneeFresh(agentById(agents, routine.agentId), at, windowMs);
  }

  function processBuckets(tasks, routines, now = Date.now(), extras) {
    const ctx = extras && typeof extras === 'object' ? extras : {};
    const agents = ctx.agents || [];
    const messages = ctx.messages || [];
    const holdMs = Number.isFinite(ctx.holdMs) ? ctx.holdMs : PROCESS_HOLD_MS;
    const at = Number.isFinite(now) ? now : Date.now();
    const live = [];
    const undelivered = [];
    for (const task of tasks || []) {
      if (!task || isServicePing(task) || silentTask(task) || agentOnPause(task) || !isOpenOrder(task, at) || isFinalRecord(task, messages)) continue;
      const status = task.orderStatus || 'sent';
      if (status !== 'sent' && status !== 'accepted' && status !== 'in_progress') continue;
      if (isLiveProcess(task, agents, at, holdMs)) {
        live.push(task);
        continue;
      }
      if (status !== 'sent' || orderDelivered(task)) continue;
      const created = Date.parse(task.createdAt || '');
      const age = Number.isFinite(created) ? now - created : Infinity;
      if (age > PROCESS_HOUR_MS) undelivered.push(task);
    }
    const pulses = (routines || []).filter((item) => routineShown(item, agents, at, holdMs));
    return { live, undelivered, pulses };
  }

  function isFinalRecord(task, messages) {
    if (!task) return true;
    const status = task.orderStatus || 'sent';
    if (status === 'done' || status === 'cancelled' || status === 'failed') return true;
    if (task.status === 'выполнена' || task.status === 'отменён') return true;
    if (task.answered === true || task.answerStatus === 'answered') return true;
    if (agentAnswered(task, messages)) return true;
    const delivered = orderDelivered(task) || task.outboxStatus === 'delivered' || task.deliveryLabel === 'Доставлено';
    return delivered && status !== 'accepted' && status !== 'in_progress';
  }

  function countsAsActiveTask(task) {
    if (!task || isServicePing(task) || silentTask(task) || isFinalRecord(task, [])) return false;
    const status = task.orderStatus || 'sent';
    return status === 'sent' || status === 'accepted' || status === 'in_progress';
  }

  function processPanel(tasks, routines, now = Date.now(), extras) {
    const buckets = processBuckets(tasks, routines, now, extras);
    const entries = buckets.live.concat(buckets.pulses);
    return {
      entries,
      total: entries.length,
      live: buckets.live,
      undelivered: buckets.undelivered,
      pulses: buckets.pulses,
    };
  }

  function countsAsQueued(task) {
    if (!task || isServicePing(task) || silentTask(task)) return false;
    if (task.orderStatus === 'cancelled' || task.orderStatus === 'done' || task.orderStatus === 'failed') return false;
    if (task.status === 'выполнена') return false;
    return task.status === 'в очереди агента' || task.delivery === 'queue' || !task.orderStatus || task.orderStatus === 'sent';
  }

  function taskBadge(task, ctx) {
    const t = task || {};
    const context = ctx || {};
    const captionOf = (item) => taskDeliveryLabel(item);
    if (t.orderStatus === 'cancelled') return ['cancel', 'Отменено'];
    if (t.orderStatus === 'failed') return ['fail', 'Не выполнен'];
    if (t.orderStatus === 'done' || t.status === 'выполнена') return ['done', 'Выполнена'];
    if (t.orderStatus === 'in_progress') return ['work', 'В работе'];
    if (t.orderStatus === 'accepted') return ['work', 'Принял'];
    if (!t.orderStatus || t.orderStatus === 'sent') {
      const code = Number(t.forwardStatus);
      const failed = t.forwardStatus != null && t.forwardStatus !== '' && !(Number.isInteger(code) && code >= 200 && code < 300);
      return [failed ? 'fail' : 'sent', captionOf(t)];
    }
    if (t.status === 'выполнена') return ['done', 'Выполнена'];
    const mode = context.mode;
    const agent = context.agent;
    const latest = context.latest;
    const working = mode ? mode === 'working' : !!(agent && agent.status === 'working');
    if (working && latest && latest.id === t.id) return ['work', 'В работе'];
    if (t.status === 'в очереди агента') return ['sent', captionOf(t)];
    if (t.status === 'отправлена Путину') return ['sent', captionOf(t)];
    if (String(t.status || '').startsWith('не отправлена')) return ['fail', 'Не отправлена'];
    if (t.forwardStatus === 0 || (t.forwardStatus && (t.forwardStatus < 200 || t.forwardStatus >= 300))) {
      return ['fail', deliveryCaption(t.forwardStatus)];
    }
    return ['sent', deliveryCaption(t.forwardStatus)];
  }

  function historyCaption(task, entry) {
    const status = entry && entry.status;
    if (task && task.orderStatus === 'cancelled' && (status === 'sent' || status === 'cancelled' || !status)) return 'Отменено';
    if (status === 'sent') return taskDeliveryLabel(task);
    const words = {
      accepted: 'принял',
      in_progress: 'в работе',
      done: 'выполнено',
      failed: 'не выполнен',
      cancelled: 'отменено',
    };
    return words[status] || status || '';
  }

  // Одна строка карточки. У Путина нет фразы «через Путина»: его маршрут putin — это его адрес.
  function directLinkPhase(agent) {
    const check = agent && agent.linkCheck;
    if (check && check.phase) return check.phase;
    const id = agent && agent.id;
    const route = agent && agent.deliveryRoute;
    const own = id === 'grok' ? (route === 'agent' || route === 'putin') : route === 'agent';
    if (own) return 'ready';
    if (id === 'grok') return 'off';
    return 'via';
  }

  const DIRECT_WARN = 'Прямая связь не работает — проверьте адрес и ключ';

  function directLinkClock(agent) {
    const iso = agent && agent.linkCheck && agent.linkCheck.answeredAt;
    if (!iso) return '';
    const parts = moscowParts(iso);
    if (!parts) return '';
    return `${parts.hour}:${parts.minute} МСК`;
  }

  // «ready» — адрес есть, свежей проверки ещё нет. Это не сбой.
  function directCardTone(agent) {
    const phase = directLinkPhase(agent);
    if (phase === 'ok') return 'ok';
    if (phase === 'checking' || phase === 'ready') return 'pending';
    return 'bad';
  }

  function directCardSummary(agent) {
    const tone = directCardTone(agent);
    if (tone === 'ok') {
      const clock = directLinkClock(agent);
      return clock ? `Прямая связь: работает ✓ (${clock})` : 'Прямая связь: работает ✓';
    }
    if (tone === 'pending') return 'Проверяю…';
    return DIRECT_WARN;
  }

  function directLinkLine(agent) {
    const check = agent && agent.linkCheck;
    if (check && check.phase === 'ok') {
      return check.answeredAtMsk ? `Связь работает · ${check.answeredAtMsk}` : 'Связь работает';
    }
    if (check && check.phase === 'checking') return 'Проверяю…';
    if (check && check.phase === 'key') return 'ключ не подошёл';
    if (check && check.phase === 'timeout') return 'агент не ответил за 5 мин';
    if (check && check.phase === 'down') return 'адрес не отвечает';
    const id = agent && agent.id;
    const route = agent && agent.deliveryRoute;
    const own = id === 'grok' ? (route === 'agent' || route === 'putin') : route === 'agent';
    if (own) return 'Прямая связь: подключена';
    if (id === 'grok') return 'Прямая связь: не подключена';
    return 'Сообщение уйдёт через Путина';
  }

  function serviceAgents(agents) {
    const list = (agents || []).filter((agent) => agent && !agent.archived && !agent.vacant);
    const parts = (agent) => String(agent.number == null ? '' : agent.number).split('.').map((part) => Number(part) || 0);
    list.sort((a, b) => {
      const left = parts(a);
      const right = parts(b);
      const n = Math.max(left.length, right.length);
      for (let i = 0; i < n; i += 1) {
        const diff = (left[i] || 0) - (right[i] || 0);
        if (diff) return diff;
      }
      return String(a.id).localeCompare(String(b.id));
    });
    return list;
  }

  const SERVICE_TITLE_LIMIT = 80;
  let rememberedTasks = [];
  let rememberedNeeds = [];

  function clipServiceTitle(text) {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    if (raw.length <= SERVICE_TITLE_LIMIT) return raw;
    return `${raw.slice(0, SERVICE_TITLE_LIMIT - 1).trimEnd()}…`;
  }

  function rememberServiceLabels(tasks, needs) {
    if (Array.isArray(tasks)) rememberedTasks = tasks;
    if (Array.isArray(needs)) rememberedNeeds = needs;
  }

  function titleWithoutId(source, id) {
    const raw = String(source || '');
    const cleaned = id ? raw.split(id).join(' ') : raw;
    return clipServiceTitle(cleaned);
  }

  // На экране вместо t-N и need-… название. В базе и в атрибутах номер остаётся.
  function maskServiceIds(text, tasks, needs) {
    const taskList = Array.isArray(tasks) ? tasks : rememberedTasks;
    const needList = Array.isArray(needs) ? needs : rememberedNeeds;
    let out = String(text ?? '');
    if (!out) return out;
    const orderedNeeds = needList.filter((item) => item && item.id).slice()
      .sort((a, b) => String(b.id).length - String(a.id).length);
    for (const need of orderedNeeds) {
      const id = String(need.id);
      if (!out.includes(id)) continue;
      const title = titleWithoutId(need.what || need.title || '', id) || 'Пункт';
      const re = new RegExp(`(?<![A-Za-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9-])`, 'g');
      out = out.replace(re, title);
    }
    out = out.replace(/\bt-\d+\b/g, (id) => {
      const task = taskList.find((item) => item && item.id === id);
      if (!task) return id;
      const named = typeof task.title === 'string' ? task.title.trim() : '';
      return titleWithoutId(named || task.text || '', id) || 'Задача';
    });
    return out;
  }

  function taskDisplayTitle(task, tasks, needs) {
    if (!task) return '';
    const named = typeof task.title === 'string' ? task.title.trim() : '';
    const masked = maskServiceIds(named || task.text || '', tasks, needs);
    return clipServiceTitle(masked) || 'Задача';
  }

  function countsMatch(state, agentId, now) {
    const tasks = state.tasks || [];
    const messages = state.messages || [];
    const needs = state.needs || [];
    const ordersOk = ordersForAgent(tasks, agentId).length
      === ordersForGeneral(tasks).filter((task) => seesOrder(task, tasks, agentId)).length;
    const messagesOk = messagesForAgent(messages, tasks, agentId).length
      === messagesForGeneral(messages).filter((message) => seesMessage(message, tasks, agentId)).length;
    const needsOk = needsForAgent(needs, agentId, now).filter(isOpenNeed).length
      === needsForGeneral(needs).filter((need) => needAudience(need).has(agentId)).length;
    return ordersOk && messagesOk && needsOk;
  }

  return {
    RECENT_CLOSED_MS,
    taskExecutor,
    deliveryCaption,
    taskDeliveryLabel,
    routeLabel,
    routePhrase,
    agentAddressPlain,
    cardRouteLine,
    cardRouteSummary,
    sentRoutePhrase,
    routeSummary,
    directLinkLine,
    directLinkPhase,
    directLinkClock,
    directCardTone,
    directCardSummary,
    isServicePing,
    serviceAgents,
    moscowClock,
    formatClockMsk,
    formatDateTimeMsk,
    formatProcessStamp,
    replyWaitCaption,
    answerDeliveryCaption,
    taskAnswerText,
    ruCount,
    countsAsActiveTask,
    isOpenOrder,
    isDirectOwnerMessage,
    PROCESS_HOLD_MS,
    journalSplit,
    visibleJournal,
    isLiveProcess,
    processBuckets,
    processPanel,
    countsAsQueued,
    taskBadge,
    historyCaption,
    orderParticipantIds,
    seesOrder,
    ordersForGeneral,
    ordersForAgent,
    orderDirection,
    messageParticipantIds,
    seesMessage,
    messagesForGeneral,
    messagesForAgent,
    ownerDirectPlaque,
    correspondenceMessages,
    isStatusMark,
    isTestNeed,
    testNeeds,
    isOpenNeed,
    needClosedLabel,
    isRecentClosed,
    needAudience,
    needsForGeneral,
    needsForAgent,
    needsForIds,
    openNeedsForAgent,
    openNeedCount,
    needUrgencyView,
    countsMatch,
    rememberServiceLabels,
    maskServiceIds,
    taskDisplayTitle,
    clipServiceTitle,
  };
});
