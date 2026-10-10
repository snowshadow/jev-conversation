import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = '0.1.0';
export const BUILD = `jev-conversation-${VERSION}`;
export const USER_AGENT = `jev-conversation/${VERSION}`;
export const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

function loadCharacter() {
  const file = resolve(ROOT, 'character.json');
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('Missing character.json');
    throw new Error('Invalid character.json');
  }
  const text = (value, label, max) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed || [...trimmed].length > max) throw new Error(`character.json ${label} must be 1–${max} characters`);
    return trimmed;
  };
  const modelId = typeof raw.modelId === 'string' ? raw.modelId.trim() : '';
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(modelId)) throw new Error('Invalid character.json modelId');
  return {
    name: text(raw.name, 'name', 32),
    mark: text(raw.mark, 'mark', 2),
    tagline: text(raw.tagline, 'tagline', 80),
    modelId,
    boundary: text(raw.boundary, 'boundary', 500),
  };
}

function envFile(file) {
  try {
    return Object.fromEntries(readFileSync(file, 'utf8').split(/\r?\n/).flatMap(line => {
      const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match) return [];
      return [[match[1], match[2].replace(/^(['"])(.*)\1$/, '$2')]];
    }));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export function llmConfig(env, shared = {}) {
  const llmProvider = env.LLM_PROVIDER || 'deepseek';
  if (!['opencode-go', 'opencode', 'deepseek'].includes(llmProvider)) throw new Error('Invalid LLM_PROVIDER');
  const openCode = llmProvider.startsWith('opencode');
  return {
    llmProvider,
    llmKeyName: openCode ? 'OPENCODE_API_KEY' : 'DEEPSEEK_API_KEY',
    deepseekKey: openCode ? env.OPENCODE_API_KEY || '' : env.DEEPSEEK_API_KEY || shared.DEEPSEEK_API_KEY || '',
    deepseekBase: env.DEEPSEEK_BASE_URL || (llmProvider === 'opencode-go' ? 'https://opencode.ai/zen/go/v1'
      : openCode ? 'https://opencode.ai/zen/v1' : 'https://api.deepseek.com'),
    actorModel: env.DEEPSEEK_MODEL || (openCode ? 'deepseek-v4.1-flash' : 'deepseek-flash'),
  };
}

export function loadConfig(overrides = {}) {
  const env = { ...envFile(resolve(ROOT, '.env.local')), ...process.env };
  const numeric = (name, fallback, min = 0) => {
    const value = env[name] ? Number(env[name]) : fallback;
    if (!Number.isFinite(value) || value < min) throw new Error(`Invalid ${name}`);
    return value;
  };
  const shared = env.DEEPSEEK_ENV_FILE ? envFile(resolve(ROOT, env.DEEPSEEK_ENV_FILE)) : {};
  const config = {
    host: env.AGENT_HOST || '127.0.0.1', port: numeric('PORT', 5271, 1),
    ...llmConfig(env, shared),
    typesafeKey: env.TYPESAFE_API_KEY || '', apiKey: env.AGENT_API_KEY || '',
    typesafeBase: env.TYPESAFE_BASE_URL || 'https://api.typesafe.ai',
    jevModel: env.TYPESAFE_MODEL || 'jev-latest',
    jevTimeoutMs: numeric('JEV_TIMEOUT_MS', 10000, 1),
    llmTimeoutMs: numeric('LLM_TIMEOUT_MS', 60000, 1),
    failureMode: env.JEV_FAILURE_MODE || 'error',
    contextTokens: numeric('CONTEXT_TOKENS', 12000, 512),
    reserveTokens: numeric('RESERVE_TOKENS', 1500, 256),
    keepRecentTokens: numeric('KEEP_RECENT_TOKENS', 3000, 128),
    summaryMaxTokens: numeric('SUMMARY_MAX_TOKENS', 1200, 64),
    actorTemperature: numeric('ACTOR_TEMPERATURE', 0.8),
    strategyTemperature: numeric('STRATEGY_TEMPERATURE', 0.35),
    character: loadCharacter(),
    persona: readFileSync(resolve(ROOT, 'persona.md'), 'utf8'),
    dataDir: resolve(ROOT, env.DATA_DIR || 'data'),
    ...overrides,
  };
  if (!['error', 'no_control'].includes(config.failureMode)) throw new Error('Invalid JEV_FAILURE_MODE');
  if (config.contextTokens <= config.reserveTokens + config.keepRecentTokens + config.summaryMaxTokens)
    throw new Error('Context budget must exceed reserve + recent + summary');
  if (config.actorTemperature > 2 || config.strategyTemperature > 2) throw new Error('Invalid temperature');
  config.promptHash = hash(config.persona);
  return config;
}

export class AgentError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export function publicError(error) {
  return error instanceof AgentError
    ? { status: error.status, error: { code: error.code, message: error.message } }
    : { status: 500, error: { code: 'internal_error', message: 'Agent 内部错误，请按 request_id 查看本地 trace。' } };
}
