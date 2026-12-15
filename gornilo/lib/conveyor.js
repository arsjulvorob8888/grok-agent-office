// Один такт: берём самую старую незакрытую идею и сдвигаем на следующий этап.

const { STAGE_WORK, nextStage, stageLabel, clip } = require('./stages');
const { publicError } = require('./store');

async function tick(store, providers) {
  const item = store.nextActionable();
  if (!item) {
    const entry = await store.addLog('Пульс: очередь пуста, конвейер ждёт идею.', { persist: false });
    console.log(entry.message);
    return { kind: 'idle', log: entry };
  }

  // Этап запоминаем до updateStage: тот же объект идеи получит новый stage.
  const from = item.stage;
  const work = STAGE_WORK[from] || {
    providerId: null,
    actor: 'неизвестный этап',
    task: from,
  };
  const provider = work.providerId ? providers.forStage(from) : null;
  let outcomeText = 'заглушка: для этапа нет поставщика, карточка всё равно едет дальше.';
  if (provider) {
    try {
      const outcome = await provider.complete({
        stage: from,
        task: work.task,
        text: item.text,
      });
      outcomeText = outcome.text;
    } catch (err) {
      outcomeText = `заглушка перехватила сбой (${publicError(err)})`;
    }
  }

  const next = nextStage(from);
  const updated = await store.updateStage(item.id, next);
  const message = `«${clip(item.text)}»: ${stageLabel(from)} → ${stageLabel(next)}. ${work.actor}: ${outcomeText}`;
  const entry = await store.addLog(message, { persist: true });
  console.log(message);
  return { kind: 'move', item: updated, log: entry };
}

module.exports = { tick };
