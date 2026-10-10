import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { loadConfig, AgentError, publicError, BUILD, ROOT } from './config.mjs';
import { Store } from './store.mjs';
import { runAgent, metadata } from './agent.mjs';
import { manualDecisions } from './diagnostics.mjs';

function json(res, status, value) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw new AgentError(413, 'body_too_large', '请求不得超过 2 MB。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new AgentError(400, 'invalid_json', '请求正文不是有效 JSON。'); }
}
function authorized(req, config) {
  if (!config.apiKey) return true;
  const received = Buffer.from(req.headers.authorization || '');
  const wanted = Buffer.from(`Bearer ${config.apiKey}`);
  return received.length === wanted.length && timingSafeEqual(received, wanted);
}

export function createAgentServer(configProvider = loadConfig) {
  return createServer(async (req, res) => {
    const id = randomUUID(), abort = new AbortController();
    res.setHeader('X-Request-Id', id);
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    let heartbeat;
    try {
      const config = configProvider();
      const store = new Store(config.dataDir);
      const path = new URL(req.url, 'http://localhost').pathname;
      const localAddress = req.socket.localAddress?.replace(/^::ffff:/, '');
      const localHost = localAddress?.includes(':') ? `[${localAddress}]` : localAddress;
      const allowedHosts = new Set([`127.0.0.1:${req.socket.localPort}`, `localhost:${req.socket.localPort}`,
        `${localHost}:${req.socket.localPort}`]);
      if (!allowedHosts.has(req.headers.host) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`))
        throw new AgentError(403, 'origin_not_allowed', '仅允许通过本服务地址进行同源访问。');
      const assets = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'],
        '/decision-view.js': ['decision-view.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
      if (req.method === 'GET' && Object.hasOwn(assets, path)) {
        const [file, type] = assets[path];
        res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
        return res.end(await readFile(resolve(ROOT, 'public', file)));
      }
      if (!authorized(req, config)) throw new AgentError(401, 'unauthorized', '需要有效的本地 Agent API key。');
      if (req.method === 'POST' && path === '/api/decisions')
        return json(res, 200, await manualDecisions(config, store, await readBody(req)));
      if (req.method === 'GET' && path === '/healthz') {
        const ready = !!(config.deepseekKey && config.typesafeKey);
        return json(res, ready ? 200 : 503, { ok: true, configured: ready,
          providers: { [config.llmProvider]: !!config.deepseekKey, jev: !!config.typesafeKey }, build: BUILD,
          note: '配置存在不代表上游可用；真实调用见 trace。' });
      }
      if (req.method === 'GET' && path === '/meta') return json(res, 200, metadata(config));
      if (req.method === 'GET' && path === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: config.character.modelId, object: 'model', owned_by: 'local' }] });
      const tracePath = path.match(/^\/traces\/([a-zA-Z0-9-]+)$/);
      if (req.method === 'GET' && tracePath) {
        const trace = await store.read('traces', tracePath[1]);
        return json(res, trace ? 200 : 404, trace || { error: { code: 'not_found', message: '未找到 trace。' } });
      }
      if (req.method !== 'POST' || !['/v1/chat/completions', '/api/chat'].includes(path)) throw new AgentError(404, 'not_found', '接口不存在。');
      const body = await readBody(req);
      const stream = body?.stream === true;
      const created = Math.floor(Date.now() / 1000);
      const send = async value => {
        if (abort.signal.aborted || res.destroyed) throw new AgentError(499, 'cancelled', '客户端已断开。');
        if (!res.headersSent) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no', 'X-Build': BUILD, 'X-Prompt-Version': config.promptHash });
          heartbeat = setInterval(() => { if (!res.destroyed) res.write(': ping\n\n'); }, 10000);
          heartbeat.unref();
        }
        if (!res.write(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`))
          await once(res, 'drain', { signal: abort.signal });
      };
      const result = await runAgent(config, store, body, { id, sessionId: req.headers['x-session-id'],
        source: path === '/api/chat' ? 'manual' : 'api', signal: abort.signal,
        onDelta: stream ? (content, model) => send({ id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { content }, finish_reason: null }] }) : undefined });
      if (stream) {
        await send({ id, object: 'chat.completion.chunk', created, model: result.model,
          choices: [{ index: 0, delta: {}, finish_reason: result.trace.finishReason }],
          metadata: { ...result.metadata, model: result.model },
          agent: { strategy: result.trace.decision.selected, degraded: result.trace.decision.degraded,
            compaction: result.trace.compaction.triggered, trace_url: `/traces/${id}` }, usage: result.trace.actorUsage });
        await send('[DONE]'); res.end();
      } else json(res, 200, { id, object: 'chat.completion', created, model: result.model,
        choices: [{ index: 0, message: { role: 'assistant', content: result.text }, finish_reason: result.trace.finishReason }],
        metadata: { ...result.metadata, model: result.model }, usage: result.trace.actorUsage,
        agent: { strategy: result.trace.decision.selected, degraded: result.trace.decision.degraded, trace_url: `/traces/${id}` } });
    } catch (error) {
      if (!res.destroyed) {
        const failure = publicError(error);
        if (res.headersSent) res.end(`data: ${JSON.stringify({ error: failure.error, id })}\n\n`);
        else json(res, failure.status, { error: failure.error, id });
      }
    } finally { if (heartbeat) clearInterval(heartbeat); }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const server = createAgentServer();
  server.requestTimeout = 120000;
  server.listen(config.port, config.host, () => console.log(`Jev Conversation: http://${config.host}:${config.port} (${BUILD})`));
  server.on('error', error => { console.error(`Server failed: ${error.code || 'unknown'}`); process.exitCode = 1; });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
