// Поставщики моделей. Сейчас все вызовы — заглушки: наружу ничего не уходит.
// Нет ключа — шаг пропускается, процесс не падает. Ключи только из окружения.

const { STAGE_WORK } = require('./stages');

function envPresent(name) {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() !== '';
}

class ModelProvider {
  constructor({ id, title, role, envKeys }) {
    this.id = id;
    this.title = title;
    this.role = role;
    this.envKeys = envKeys;
  }

  configured() {
    return this.envKeys.some((key) => envPresent(key));
  }

  // Заглушка. Настоящий HTTP/CLI появится отдельно и не должен звать сеть отсюда.
  async complete() {
    if (this.configured()) {
      return {
        stub: true,
        configured: true,
        text: 'ключ на месте, вызов ещё заглушка — наружу ничего не отправлено.',
      };
    }
    return {
      stub: true,
      configured: false,
      text: 'ключ не задан, шаг пропущен без ошибки.',
    };
  }

  describe() {
    return {
      id: this.id,
      title: this.title,
      role: this.role,
      configured: this.configured(),
    };
  }
}

function createProviders() {
  const list = [
    new ModelProvider({
      id: 'grok',
      title: 'Grok (рутина, вебхук)',
      role: 'синтез и слепой судья',
      envKeys: ['GROK_WEBHOOK_URL'],
    }),
    new ModelProvider({
      id: 'cloudru',
      title: 'Cloud.ru Foundation Models',
      role: 'DeepSeek — объём и подидеи, GigaChat — критика',
      envKeys: ['CLOUDRU_API_KEY', 'CLOUDRU_SECRET'],
    }),
    new ModelProvider({
      id: 'codex',
      title: 'ChatGPT через Codex CLI',
      role: 'дневной гость на зарубежном VPS, не опора конвейера',
      envKeys: ['CODEX_CLI_URL'],
    }),
  ];
  const byId = new Map(list.map((provider) => [provider.id, provider]));
  return {
    list,
    get(id) {
      return byId.get(id) || null;
    },
    describe() {
      return list.map((provider) => provider.describe());
    },
    forStage(stage) {
      const work = STAGE_WORK[stage];
      if (!work) return null;
      return byId.get(work.providerId) || null;
    },
  };
}

module.exports = {
  ModelProvider,
  createProviders,
};
