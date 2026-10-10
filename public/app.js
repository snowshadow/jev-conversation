import { decisionView, rememberDecisionState } from './decision-view.js';

const $ = selector => document.querySelector(selector);
const storageKey = 'jev-conversation.chats.v1';
const character = { name: '角色', mark: '角', tagline: '' };
function applyCharacter(meta) {
  if (!meta?.character) return;
  character.name = meta.character;
  character.mark = meta.character_mark || [...meta.character][0];
  character.tagline = meta.character_tagline || '';
  document.title = `和${character.name}聊聊`;
  $('#brand')?.setAttribute('aria-label', `和${character.name}聊聊首页`);
  $('#brand-mark').textContent = character.mark;
  $('#brand-name').textContent = character.name;
  $('#brand-tagline').textContent = character.tagline;
  $('#avatar-mark').textContent = character.mark;
  $('#character-name').textContent = character.name;
  $('#character-tagline').textContent = character.tagline;
  $('#message-label').textContent = `给${character.name}发消息`;
  $('#footer-note').textContent = `${character.name} 是 AI 角色。聊天记录保存在当前浏览器，刷新后可以继续。`;
}
let sessions = [], activeId, busy = false, controller;
let storageWarning = '';
const decisionStates = new Map(), decisionRequests = new Map();
const conversationMessages = session => session.messages.map(({ role, content }) => ({ role, content }));
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
  sessions = Array.isArray(saved?.sessions) ? saved.sessions.filter(s => typeof s.id === 'string' && Array.isArray(s.messages)) : [];
  activeId = saved?.activeId;
  for (const session of sessions) if (session.pending?.state === 'generating') {
    session.pending.state = 'failed'; session.pending.error = '上次回复被中断了，可以重新发送。';
  }
} catch { storageWarning = '暂时无法读取浏览器中的聊天记录。'; }
const current = () => sessions.find(s => s.id === activeId);
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify({ activeId, sessions })); }
  catch { storageWarning = '浏览器保存失败，刷新页面可能丢失这次聊天。'; }
}
function setNotice(text = '') { $('#notice').textContent = text || storageWarning; }
async function hydrateDecisions(session) {
  if (!session.messages.some(m => m.role === 'assistant')) return;
  const snapshot = JSON.stringify(conversationMessages(session));
  const request = Symbol(); decisionRequests.set(session.id, request);
  decisionStates.set(session.id, 'loading');
  try {
    const response = await fetch('/api/decisions', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: session.id, messages: JSON.parse(snapshot) }) });
    if (!response.ok) throw new Error('decision_read_failed');
    const data = await response.json();
    if (decisionRequests.get(session.id) !== request || JSON.stringify(conversationMessages(session)) !== snapshot) return;
    session.decisions = Object.fromEntries(data.items.map(item => [item.messageIndex, item]));
    session.strategies = data.strategies;
    decisionStates.set(session.id, 'ready'); persist();
  } catch {
    if (decisionRequests.get(session.id) !== request) return;
    decisionStates.set(session.id, 'failed');
  }
  if (activeId === session.id && !busy) renderMessages();
}
function newSession() {
  if (busy) return;
  // getRandomValues also works on LAN HTTP origins, where randomUUID is unavailable.
  const sessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const session = { id: `manual-${sessionId}`, title: '新的对话', createdAt: new Date().toISOString(), messages: [], pending: null };
  sessions.unshift(session); activeId = session.id;
  persist(); renderSidebar(); renderMessages(true); $('#message').value = ''; updateComposer(); $('#message').focus();
}
function renderSidebar() {
  const nav = $('#sessions'); nav.replaceChildren();
  for (const session of sessions) {
    const button = document.createElement('button'); button.className = `session${session.id === activeId ? ' active' : ''}`;
    button.disabled = busy; button.setAttribute('aria-current', session.id === activeId ? 'true' : 'false');
    const title = document.createElement('span'); title.className = 'session-title'; title.textContent = session.title;
    const time = document.createElement('time'); time.dateTime = session.createdAt;
    time.textContent = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(session.createdAt));
    button.append(title, time);
    button.addEventListener('click', () => { if (busy) return; activeId = session.id; persist(); renderSidebar(); renderMessages(true); $('#message').value = ''; updateComposer(); hydrateDecisions(session); });
    nav.append(button);
  }
  $('#new-chat').disabled = busy;
}
function addMessage(role, content, pending = false) {
  const row = document.createElement('article'); row.className = `message-row ${role}${pending ? ' pending' : ''}`;
  const speaker = document.createElement('div'); speaker.className = 'speaker'; speaker.textContent = role === 'user' ? '你' : character.name;
  const bubble = document.createElement('div'); bubble.className = 'bubble'; bubble.textContent = content;
  row.append(speaker, bubble); $('#messages').append(row); return row;
}
function renderMessages(forceBottom = false) {
  const scroll = $('#conversation'); const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 110;
  const box = $('#messages'); rememberDecisionState(box); box.replaceChildren();
  const session = current();
  if (!session.messages.length && !session.pending) {
    const empty = document.createElement('div'); empty.className = 'empty';
    const eyebrow = document.createElement('div'); eyebrow.className = 'eyebrow'; eyebrow.textContent = 'A MOMENT TO TALK';
    const title = document.createElement('h2'); title.textContent = '今天，想聊点什么？';
    const description = document.createElement('p'); description.textContent = '说一件小事，或者只是坐一会儿。';
    const suggestions = document.createElement('div'); suggestions.className = 'suggestions';
    for (const text of ['今天有点累，陪我聊两句', '最近有没有什么有趣的发现', '先认识一下吧']) {
      const button = document.createElement('button'); button.textContent = text;
      button.addEventListener('click', () => { $('#message').value = text; updateComposer(); $('#message').focus(); }); suggestions.append(button);
    }
    empty.append(eyebrow, title, description, suggestions); box.append(empty);
  }
  for (const [index, m] of session.messages.entries()) {
    const row = addMessage(m.role, m.content);
    if (m.role === 'assistant') row.append(decisionView(session.decisions?.[index], session.strategies,
      `${session.id}:${index}`, decisionStates.get(session.id), character.name));
  }
  if (session.pending) {
    addMessage('user', session.pending.user);
    const pending = session.pending;
    const row = addMessage('assistant', pending.reply || (busy ? `${character.name}正在想怎么接话…` : '这次回复没有完成。'), !pending.reply);
    if (pending.state === 'failed') {
      const error = document.createElement('div'); error.className = 'message-error'; error.textContent = pending.error;
      const retry = document.createElement('button'); retry.className = 'retry'; retry.textContent = '重新发送';
      retry.addEventListener('click', () => send(pending.user)); row.append(error, retry);
    }
  }
  if (forceBottom || nearBottom) scroll.scrollTop = scroll.scrollHeight;
}
function updateComposer() {
  $('#send').disabled = busy || !$('#message').value.trim(); $('#send').hidden = busy; $('#stop').hidden = !busy;
  $('#message').disabled = busy; setNotice();
}
async function send(text) {
  if (busy || !text.trim()) return;
  const session = current();
  session.pending = { user: text.trim(), reply: '', state: 'generating', error: '' };
  if (!session.messages.length) session.title = text.trim().slice(0, 22);
  busy = true; controller = new AbortController(); $('#message').value = '';
  persist(); renderSidebar(); renderMessages(true); updateComposer();
  let reader;
  try {
    const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: session.id, stream: true, messages: [...conversationMessages(session), { role: 'user', content: text.trim() }] }), signal: controller.signal });
    session.pending.requestId = response.headers.get('x-request-id');
    if (!response.ok) {
      const value = await response.json().catch(() => null);
      throw new Error(value?.error?.message || `连接失败（${response.status}），请稍后重试。`);
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('服务没有返回有效的回复。');
    reader = response.body.getReader();
    const decoder = new TextDecoder(); let buffer = '', completed = false;
    while (!completed) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done }); if (done) buffer += '\n\n';
      buffer = buffer.replace(/\r\n/g, '\n'); let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
        if (!data) continue;
        if (data.trim() === '[DONE]') { completed = true; break; }
        const part = JSON.parse(data);
        if (part.error) throw new Error(part.error.message || '回复中断，请重试。');
        const delta = part.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') { session.pending.reply += delta; persist(); renderMessages(); }
      }
      if (done && !completed) throw new Error('连接提前结束，这次回复没有完成。');
    }
    if (!session.pending.reply.trim()) throw new Error('没有收到回复，请重试。');
    session.messages.push({ role: 'user', content: text.trim() }, { role: 'assistant', content: session.pending.reply.trim() });
    session.pending = null;
  } catch (error) {
    session.pending.state = 'failed';
    session.pending.error = controller.signal.aborted ? '已停止，未完成的回复不会用于后续聊天。' : error.message || '连接失败，请重试。';
  } finally {
    await reader?.cancel().catch(() => {}); busy = false; controller = null;
    persist(); renderSidebar(); renderMessages(); updateComposer(); $('#message').focus();
    hydrateDecisions(session);
  }
}
$('#composer').addEventListener('submit', e => { e.preventDefault(); send($('#message').value); });
$('#message').addEventListener('input', () => { updateComposer(); $('#message').style.height = 'auto'; $('#message').style.height = `${Math.min($('#message').scrollHeight, 180)}px`; });
$('#message').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send($('#message').value); } });
$('#new-chat').addEventListener('click', newSession);
$('#stop').addEventListener('click', () => controller?.abort());
if (!current()) { if (sessions.length) activeId = sessions[0].id; else newSession(); }
renderSidebar(); renderMessages(true); updateComposer();
hydrateDecisions(current());
fetch('/healthz').then(r => { $('#connection').textContent = r.ok ? '可以开始聊天' : '服务需要配置'; }).catch(() => { $('#connection').textContent = '暂时未连接'; });
fetch('/meta').then(r => r.ok ? r.json() : null).then(meta => { applyCharacter(meta); if (!busy) renderMessages(); }).catch(() => {});
