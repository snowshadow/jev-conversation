const expanded = new Set();
export function rememberDecisionState(container) {
  for (const details of container.querySelectorAll('details[data-decision-key]')) {
    if (details.open) expanded.add(details.dataset.decisionKey);
    else expanded.delete(details.dataset.decisionKey);
  }
}
const names = { statement: '接住并陈述', detail: '追问一个细节', perspective: '提供一个视角',
  recall: '连接已有记忆', bridge: '转向相邻话题', activity: '提议一个小互动', NO_CONTROL: '不额外干预' };
export const strategyName = id => names[id] || id || '未记录';
const number = value => Number.isFinite(value) ? value.toFixed(2) : '未记录';
const percent = value => Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—';
const duration = value => Number.isFinite(value) ? `${(value / 1000).toFixed(2)} 秒` : '未记录';

// Explain recorded model output and deterministic policy only; no generated rationale.
export function decisionCopy(item, characterName = '角色') {
  const d = item.decision;
  const change = { first: '本轮首次选择', same: '策略未变', changed: '策略已变', unknown: '上一轮未记录' }[item.change] || '无法比较';
  let reason;
  if (d.degraded) reason = 'Jev 调用失败，本轮按配置降级：不添加互动建议。不能把这次降级当作 Jev 的判断。';
  else if (d.reason === 'intervention_not_warranted') reason = `Jev 的干预值为 ${number(d.intervention)}${d.rules ? `，低于程序阈值 ${number(d.rules.intervention)}` : '；旧记录未保存当时的阈值'}。因此本轮不添加互动建议，由${characterName}自然回应。`;
  else if (d.reason === 'no_suitable_candidate') reason = 'Jev 建议干预，但没有候选通过程序的适配门槛，因此本轮不添加互动建议。';
  else if (d.reason === 'jev_scored') reason = d.rules?.temperature === 0
    ? 'Jev 评分后，程序排除不适合的候选，扣除重复惩罚，再从入围候选中选择调整分最高的一项。'
    : 'Jev 评分后，程序排除不适合的候选，扣除重复惩罚，再按下表概率选择一项。最高原始分不保证被选中。';
  else reason = '这条记录没有保存可解释的选择原因。';
  const o = item.observation;
  let observation = '待下一轮观察。你再发一条消息时，Jev 会顺带判断这条回复实际采用的主要方式。';
  if (o?.status === 'uncertain') observation = 'Jev 在后续轮次未能可靠归类这条回复，暂不判断是否执行了建议。';
  if (o?.status === 'classified') observation = `Jev 观察为「${strategyName(o.strategy)}」。${item.selected === 'NO_CONTROL'
    ? '本轮没有下发建议，因此不评价建议是否执行。'
    : o.strategy === item.selected ? '与下发的建议一致。' : `与建议「${strategyName(item.selected)}」不同，可能没有按建议执行。`}`;
  return { change, reason, observation };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function section(title, text) {
  const part = el('section', 'decision-section');
  part.append(el('h3', '', title));
  if (text) part.append(el('p', '', text));
  return part;
}

export function decisionView(item, strategies, key, state, characterName = '角色') {
  if (!item) return el('div', 'decision-placeholder', state === 'failed'
    ? '决策详情暂时未能读取，切换对话或刷新后重试。'
    : state === 'ready' ? '这条回复暂无可匹配的决策记录。' : '正在读取 Jev 决策…');
  const d = item.decision, copy = decisionCopy(item, characterName);
  const details = el('details', `decision-card${d.degraded ? ' degraded' : ''}`);
  details.dataset.decisionKey = key;
  details.open = expanded.has(key);
  const summary = el('summary', 'decision-summary');
  summary.append(el('span', 'decision-brand', 'Jev'), el('span', 'decision-selected', d.degraded ? '调用失败 · 已降级' : strategyName(item.selected)),
    el('span', `decision-change${item.change === 'changed' ? ' changed' : ''}`, copy.change),
    el('span', 'decision-duration', duration(item.timing?.jevMs)), el('span', 'decision-expand', '详情'));
  details.append(summary);
  const body = el('div', 'decision-body');
  if (state === 'failed') body.append(el('p', 'decision-warning', '正在显示已保存的记录；执行观察暂未能更新。'));
  const selection = section('这一轮怎么选', copy.reason);
  if (item.previousSelected !== null) selection.prepend(el('p', 'decision-transition', `${strategyName(item.previousSelected)} → ${strategyName(item.selected)}`));
  selection.append(el('p', 'decision-note', '“策略变化”比较相邻两轮下发的建议；回复实际采用的方式见下方执行观察。'));
  if (Number.isFinite(d.intervention) && d.reason !== 'intervention_not_warranted')
    selection.append(el('p', 'decision-metric', `干预值 ${number(d.intervention)} / 1${d.rules ? ` · 程序阈值 ${number(d.rules.intervention)}` : ' · 当时阈值未记录'}`));
  body.append(selection);

  if (d.scores?.length) {
    const scores = section('候选评分与选择');
    scores.append(el('p', 'decision-note', 'Jev 评分 0–2：0 违背当前意图，1 需要额外配合，2 可直接承接。重复扣分与选择概率由程序计算。'));
    const scroll = el('div', 'decision-table-scroll'); scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', '候选策略评分表，可横向滚动');
    const table = el('table', 'decision-table');
    table.append(el('caption', 'sr-only', '本轮候选策略评分、重复惩罚与程序选择概率'));
    const head = el('thead'), row = el('tr');
    for (const label of ['候选策略', 'Jev 分数', '重复扣分', '调整分', '选择概率', '结果']) {
      const th = el('th', '', label); th.scope = 'col'; row.append(th);
    }
    head.append(row); table.append(head);
    const tbody = el('tbody');
    for (const s of d.scores) {
      const weighted = d.weighted.find(w => w.id === s.id);
      const sampled = Object.hasOwn(d.distribution, s.id);
      const chosen = item.selected === s.id;
      const tr = el('tr', chosen ? 'selected' : '');
      const name = el('th', '', strategyName(s.id)); name.scope = 'row';
      const score = el('td', '', number(s.score));
      score.append(el('small', '', `P(0) ${percent(s.probabilities?.['0'])}`));
      const result = chosen ? '已选择' : item.selected === 'NO_CONTROL' ? '未采样'
        : sampled ? '入围' : weighted ? '与最高分差距过大' : '未过门槛';
      tr.append(name, score, el('td', '', weighted ? `−${number(weighted.repetitionPenalty)}` : '—'),
        el('td', '', weighted ? number(weighted.weight) : '—'),
        el('td', '', sampled ? percent(d.distribution[s.id]) : '—'), el('td', 'candidate-result', result));
      tbody.append(tr);
    }
    table.append(tbody); scroll.append(table); scores.append(scroll);
    if (d.rules) scores.append(el('p', 'decision-note', `适配门槛：分数 ≥ ${number(d.rules.minScore)} 且 P(0) < ${percent(d.rules.maxBadProbability)}。只保留与最高原始分相差不超过 ${number(d.rules.maxScoreGap)} 的候选；每次同类观察扣 ${number(d.rules.repetitionPenalty)} 分，逐轮按 ${number(d.rules.repetitionDecay)} 衰减。采样温度 ${number(d.rules.temperature)}。`));
    else scores.append(el('p', 'decision-note', '旧记录没有保存当时的规则参数；此处只展示已记录的评分与选择结果。'));
    if (d.observedHistory.length) scores.append(el('p', 'decision-note', `本轮用于计算重复的实际观察（从早到晚）：${d.observedHistory.map(strategyName).join(' → ')}。`));
    scores.append(el('p', 'decision-note', 'P(0) 是 Jev 对“不适合”的估计；选择概率是程序的采样概率，均不是回复质量或准确率。'));
    body.append(scores);
  }

  const hint = strategies?.find(s => s.id === item.selected)?.guidance;
  if (hint) body.append(section(`给${characterName}的互动建议`, hint + ' 若与用户本轮明确意图或角色定义冲突，就忽略这项建议。'));
  const observation = section('执行观察 · 下一轮补评', copy.observation);
  if (Number.isFinite(item.observation?.confidence)) observation.append(el('p', 'decision-metric', `分类置信度 ${number(item.observation.confidence)} / 1 · ${item.observation.model || '模型未记录'}`));
  observation.append(el('p', 'decision-note', '这是 Jev 对已发出文字的主要互动方式所作的判断，可能判断错误；不等同于回复质量评分或已验证的准确率。'));
  body.append(observation);
  const performance = section('调用表现');
  const metrics = el('dl', 'decision-metrics');
  for (const [label, value] of [['Jev 决策', duration(item.timing?.jevMs)], [`${characterName}生成`, duration(item.timing?.actorMs)],
    ['首字等待', duration(item.timing?.firstContentMs)], ['本轮总耗时', duration(item.timing?.totalMs)]]) {
    const group = el('div'); group.append(el('dt', '', label), el('dd', '', value)); metrics.append(group);
  }
  performance.append(metrics, el('p', 'decision-note', `决策模型：${d.model || '未获得有效返回'} · 回复模型：${item.actorModel || '未记录'}`));
  if (item.compaction?.triggered) performance.append(el('p', 'decision-note', `本轮使用历史摘要${item.compaction.cacheHit ? '（复用已有摘要）' : '（新生成摘要）'}。`));
  const trace = el('a', 'decision-trace', '查看原始记录 ↗'); trace.href = `/traces/${encodeURIComponent(item.requestId)}`;
  trace.target = '_blank'; trace.rel = 'noopener'; performance.append(trace);
  body.append(performance); details.append(body); return details;
}
