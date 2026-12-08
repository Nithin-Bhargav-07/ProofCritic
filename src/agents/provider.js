const KEY_FOR = {
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  ollama: null,
};

/**
 * Resolve a live provider without importing the legacy chat module until a
 * call is actually made. That keeps every guardrail test offline and makes the
 * "no key configured" state explicit instead of a stack trace at import time.
 */
export function envProvider({ env = process.env, chatFn } = {}) {
  const name = (env.SCHOLAR_PROVIDER || 'gemini').toLowerCase();
  const keyName = KEY_FOR[name];

  if (keyName && !env[keyName]) {
    return {
      available: false,
      name,
      reason: `${keyName} is not set; the agent arm is not measured`,
    };
  }

  return {
    available: true,
    name,
    async complete({ system, user }) {
      const chat = chatFn ?? (await import('../llm.js')).chat;
      return chat({ system, user, maxTokens: 1600 });
    },
  };
}

/**
 * Deterministic provider for tests: returns queued responses in order and
 * records every request so a test can assert what the agent was allowed to see.
 */
export function scriptedProvider(responses) {
  const queue = Array.isArray(responses) ? [...responses] : [responses];
  const calls = [];

  return {
    available: true,
    name: 'scripted',
    calls,
    async complete(request) {
      calls.push(request);
      if (queue.length === 0) throw new Error('scripted provider ran out of responses');
      const next = queue.shift();
      return typeof next === 'function' ? next(request) : JSON.stringify(next);
    },
  };
}
