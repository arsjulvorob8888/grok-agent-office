// Этапы конвейера. Коды стабильны для API, подписи — для журнала и HUD.

const STAGES = ['intake', 'sub-ideas', 'synthesis', 'filter', 'ready'];

const STAGE_LABELS = {
  intake: 'приём',
  'sub-ideas': 'подидеи',
  synthesis: 'синтез',
  filter: 'отсев',
  ready: 'готово',
};

// Кто занят на этапе. Вызов модели пока заглушка, см. providers.js.
const STAGE_WORK = {
  intake: {
    providerId: 'cloudru',
    actor: 'DeepSeek через Cloud.ru',
    task: 'приём и набросок подидей',
  },
  'sub-ideas': {
    providerId: 'cloudru',
    actor: 'DeepSeek через Cloud.ru',
    task: 'подидеи',
  },
  synthesis: {
    providerId: 'grok',
    actor: 'Grok (рутина, вебхук)',
    task: 'синтез',
  },
  filter: {
    providerId: 'cloudru',
    actor: 'GigaChat через Cloud.ru',
    task: 'отсев с причиной',
  },
};

function stageLabel(stage) {
  return STAGE_LABELS[stage] || stage;
}

function nextStage(stage) {
  const index = STAGES.indexOf(stage);
  if (index < 0) return STAGES[0];
  if (index >= STAGES.length - 1) return STAGES[STAGES.length - 1];
  return STAGES[index + 1];
}

function presentIdea(item) {
  return {
    id: item.id,
    text: item.text,
    stage: item.stage,
    stageLabel: stageLabel(item.stage),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function clip(text, limit = 80) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 1)}…`;
}

module.exports = {
  STAGES,
  STAGE_LABELS,
  STAGE_WORK,
  stageLabel,
  nextStage,
  presentIdea,
  clip,
};
