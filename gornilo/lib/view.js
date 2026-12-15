// Публичный вид состояния. Архив в ответ не входит.

const VISIBLE = ['ready', 'puzzle', 'later', 'rework', 'slag'];
const DECIDED = ['ready', 'puzzle', 'later', 'rework', 'archive'];

function publicIdea(idea) {
  return {
    id: idea.id,
    status: idea.status,
    title: idea.title || '',
    essence: idea.essence || '',
    task: idea.task || '',
    analysis: idea.analysis || '',
    pros: idea.pros || '',
    cons: idea.cons || '',
    projects: idea.projects || '',
    firstStep: idea.firstStep || '',
    links: Array.isArray(idea.links) ? idea.links : [],
    scores: idea.scores || null,
    reason: idea.reason || '',
    comment: idea.comment || '',
    decision: idea.decision || '',
    decidedBy: idea.decidedBy === 'brain' || idea.decidedBy === 'owner' ? idea.decidedBy : '',
    missing: idea.missing || '',
    improves: Array.isArray(idea.improves) ? idea.improves : [],
    reworkNote: idea.reworkNote || '',
    ladderId: idea.ladderId || '',
    inputs: Array.isArray(idea.inputs) ? idea.inputs : [],
    fromOwner: idea.fromOwner === true,
    grainStage: idea.grainStage || '',
    createdAt: idea.createdAt || null,
    updatedAt: idea.updatedAt || null,
  };
}

function presentState(state, extra) {
  const ideas = Array.isArray(state.ideas) ? state.ideas : [];
  const queue = ideas.filter((idea) => idea.status === 'queue').map(publicIdea);
  const folders = {};
  for (const status of VISIBLE) {
    folders[status] = ideas.filter((idea) => idea.status === status).map(publicIdea);
  }
  const decided = ideas.filter((idea) => DECIDED.includes(idea.status)).length;
  return {
    ok: true,
    storage: extra.storage,
    note: extra.note,
    llm: {
      configured: Boolean(extra.llm && extra.llm.configured),
      model: extra.llm && extra.llm.configured ? extra.llm.model : null,
      message: extra.llm && extra.llm.configured ? '' : (extra.llm && extra.llm.message) || 'нет ключа нейросети',
    },
    cycle: {
      running: Boolean(state.meta && state.meta.running),
      lastAt: state.meta ? state.meta.lastAt : null,
      ticks: state.meta ? state.meta.ticks : 0,
      nextAt: extra.nextAt || null,
      everyMs: extra.everyMs,
      lastError: state.meta ? state.meta.lastError : null,
      requestedAt: state.meta && state.meta.requestedAt ? state.meta.requestedAt : null,
      nextRunAt: state.meta && state.meta.requestedAt ? (extra.nextRunAt || null) : null,
      nextRunLabel: state.meta && state.meta.requestedAt ? (extra.nextRunLabel || null) : null,
      thinking: Boolean(state.meta && state.meta.thinking),
      brainRecent: Boolean(extra.brainRecent),
      open: Boolean(state.meta && (state.meta.cycleOpen || state.meta.thinking || state.meta.running)),
      today: state.meta && Number.isFinite(state.meta.cycleCount) ? state.meta.cycleCount : 0,
      autoStop: state.meta && state.meta.autoStop ? state.meta.autoStop : '',
    },
    nextCycleAt: state.settings && state.settings.enabled && state.meta ? (state.meta.nextCycleAt || null) : null,
    brainWebhook: Boolean(extra.brainWebhook),
    settings: state.settings,
    queue,
    folders,
    archive: ideas.filter((idea) => idea.status === 'archive').map(publicIdea),
    progress: { decided, total: decided + queue.length },
    events: Array.isArray(state.events) ? state.events.slice(-80) : [],
    notes: Array.isArray(state.notes) ? state.notes : [],
    corrections: Array.isArray(state.corrections) ? state.corrections.slice(-50) : [],
    ownerSeeds: (Array.isArray(state.ownerSeeds) ? state.ownerSeeds : []).filter((row) => row && !row.consumedAt).slice(0, 20).map((row) => ({
      id: row.id,
      text: row.text || '',
      at: row.at || '',
      from: 'owner',
    })),
  };
}

module.exports = { presentState, publicIdea };
