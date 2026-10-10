import { AgentError, hash } from './config.mjs';
import { parseMessages, prefixKeys } from './context.mjs';
import { STRATEGIES } from './strategy.mjs';

// Match complete echoed history in the manual namespace; never join by reply text alone.
export async function manualDecisions(config, store, body) {
  if (typeof body?.session_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(body.session_id))
    throw new AgentError(400, 'invalid_session_id', '读取决策详情需要有效的 session_id。');
  const { messages } = parseMessages(body, { requireLastUser: false });
  const sessionNamespace = hash({ source: 'manual', sessionId: body.session_id });
  const keys = prefixKeys({ ...config, sessionNamespace }, messages);
  const items = [];
  let previousSelected = null, previousWasAssistant = false;
  for (let index = 0; index < messages.length; index++) {
    if (messages[index].role !== 'assistant') continue;
    const saved = await store.read('decisions', keys[index]);
    const trace = saved?.requestId ? await store.read('traces', saved.requestId) : null;
    if (!trace?.decision || trace.status !== 'completed' || trace.source !== 'manual'
      || trace.sessionNamespace !== sessionNamespace || trace.historyHash !== hash(messages.slice(0, index))
      || trace.reply?.trim() !== messages[index].content.trim()) {
      previousSelected = null; previousWasAssistant = true; continue;
    }
    const d = trace.decision;
    items.push({ messageIndex: index, requestId: trace.id, selected: d.selected,
      previousSelected, change: !previousWasAssistant ? 'first' : previousSelected === null ? 'unknown'
        : previousSelected === d.selected ? 'same' : 'changed',
      decision: { model: d.model || null, selected: d.selected, reason: d.reason, degraded: !!d.degraded,
        intervention: d.intervention ?? null, rules: d.rules || null, scores: d.scores || [], weighted: d.weighted || [],
        distribution: d.distribution || {}, observedHistory: d.observedHistory || [], policyVersion: d.policyVersion },
      observation: saved.observation || (saved.observedMove ? { status: 'classified', strategy: saved.observedMove,
        confidence: null, model: null, legacy: true } : null),
      timing: { jevMs: d.durationMs ?? null, actorMs: trace.actorDurationMs ?? null,
        firstContentMs: trace.firstContentMs ?? null, totalMs: trace.durationMs ?? null },
      compaction: { triggered: !!trace.compaction?.triggered, cacheHit: !!trace.compaction?.cacheHit },
      actorModel: trace.returnedModel || trace.requestedModel,
    });
    previousSelected = d.selected; previousWasAssistant = true;
  }
  return { items, strategies: STRATEGIES.map(s => ({ id: s.id, name: s.name, guidance: s.guidance })) };
}
