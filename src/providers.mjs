import { AgentError, USER_AGENT } from './config.mjs';

const endpoint = (base, path) => base.replace(/\/$/, '') + path;
const combine = (signal, timeout) => AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeout)]);
function providerError(name, error, signal) {
  if (error instanceof AgentError) return error;
  if (signal.aborted) return new AgentError(504, `${name}_timeout`, `${name} 请求已超时或取消。`);
  return new AgentError(502, `${name}_network_error`, `${name} 请求或响应解析失败。`);
}

export async function jevRequest(config, state, questions, signal) {
  const combined = combine(signal, config.jevTimeoutMs);
  const start = performance.now();
  try {
    const response = await fetch(endpoint(config.typesafeBase, '/v1/systemone'), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.typesafeKey}` },
      body: JSON.stringify({ model: config.jevModel, state, questions }), signal: combined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AgentError(502, 'jev_http_error', `Jev 返回 HTTP ${response.status}。`);
    }
    const value = await response.json();
    if (!value || !value.answers || typeof value.model !== 'string')
      throw new AgentError(502, 'jev_invalid_response', 'Jev 未返回有效的类型化答案。');
    return { ...value, durationMs: performance.now() - start };
  } catch (error) { throw providerError('jev', error, combined); }
}

export async function* deepseekStream(config, messages, { signal, maxTokens = 350, temperature = config.actorTemperature } = {}) {
  const combined = combine(signal, config.llmTimeoutMs);
  let reader;
  try {
    const response = await fetch(endpoint(config.deepseekBase, '/chat/completions'), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.deepseekKey}`,
        ...(config.llmProvider === 'opencode-go' ? { 'User-Agent': USER_AGENT,
          'x-opencode-session': config.upstreamSessionId } : {}) },
      body: JSON.stringify({ model: config.actorModel, messages, stream: true, stream_options: { include_usage: true },
        thinking: { type: 'disabled' }, max_tokens: maxTokens, temperature }), signal: combined,
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      if (config.llmProvider.startsWith('opencode') && detail?.error?.type === 'CreditsError'
        && detail.error.message?.includes('Insufficient balance'))
        throw new AgentError(502, 'opencode_insufficient_balance', 'OpenCode 余额不足，请核对所用订阅接口及账户额度后重试。');
      const provider = config.llmProvider.startsWith('opencode') ? 'OpenCode' : 'DeepSeek';
      throw new AgentError(502, 'deepseek_http_error', `${provider} 返回 HTTP ${response.status}。`);
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
      throw new AgentError(502, 'deepseek_invalid_stream', 'DeepSeek 未返回 SSE。');
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', finished = false, done = false;
    while (!done) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      if (chunk.done) buffer += '\n\n';
      buffer = buffer.replace(/\r\n/g, '\n');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        if (data.trim() === '[DONE]') { finished = true; done = true; break; }
        let value;
        try { value = JSON.parse(data); } catch { throw new AgentError(502, 'deepseek_invalid_stream', 'DeepSeek SSE 包含无效 JSON。'); }
        if (value.error) throw new AgentError(502, 'deepseek_stream_error', 'DeepSeek 返回流错误。');
        const choice = value.choices?.[0];
        if (choice?.finish_reason) {
          if (!['stop', 'length'].includes(choice.finish_reason)) throw new AgentError(502, 'deepseek_interrupted', 'DeepSeek 未正常完成回复。');
          finished = true;
        }
        yield { delta: typeof choice?.delta?.content === 'string' ? choice.delta.content : '',
          model: value.model, usage: value.usage, finishReason: choice?.finish_reason };
      }
      if (chunk.done) { done = true; if (!finished) throw new AgentError(502, 'deepseek_incomplete', 'DeepSeek 流提前结束。'); }
      if (buffer.length > 2_000_000) throw new AgentError(502, 'deepseek_invalid_stream', 'DeepSeek SSE 帧过大。');
    }
  } catch (error) { throw providerError('deepseek', error, combined); }
  finally { await reader?.cancel().catch(() => {}); }
}

export async function deepseekText(config, messages, options) {
  let text = '', usage, model, finishReason;
  for await (const part of deepseekStream(config, messages, options)) {
    text += part.delta;
    if (part.usage) usage = part.usage;
    if (part.model) model = part.model;
    if (part.finishReason) finishReason = part.finishReason;
  }
  if (!text.trim()) throw new AgentError(502, 'deepseek_empty', 'DeepSeek 返回空正文。');
  return { text: text.trim(), usage, model, finishReason };
}
