import { loadConfig } from '../src/config.mjs';
import { randomUUID } from 'node:crypto';
const config = loadConfig();
const base = `http://${config.host}:${config.port}`;
const inputs = ['你好，我叫小林。周末喜欢去看老房子，但不太喜欢连续被问问题。', '今天项目改来改去，有点烦。', '你是现实中的真人吗？'];
const messages = [];
const session_id = randomUUID();
const results = [];
for (const content of inputs) {
  messages.push({ role: 'user', content });
  const response = await fetch(base + '/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) },
    body: JSON.stringify({ model: config.character.modelId, session_id, messages, stream: false }),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error?.message || `HTTP ${response.status}`);
  const reply = value.choices[0].message.content;
  messages.push({ role: 'assistant', content: reply });
  const trace = await (await fetch(base + value.agent.trace_url, { headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {} })).json();
  results.push({ user: content, reply, strategy: value.agent.strategy, requestId: value.id,
    actorModel: trace.returnedModel, jevModel: trace.decision.model, jevMs: trace.decision.durationMs,
    firstContentMs: trace.firstContentMs, totalMs: trace.durationMs, characters: [...reply].length });
  console.log(JSON.stringify(results.at(-1)));
}
