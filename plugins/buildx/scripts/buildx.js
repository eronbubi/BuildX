#!/usr/bin/env node
// BuildX - API cost, tokens and duration of Claude Code sessions.
// Usage: node buildx.js [--card] [--session <id>] [last | session | all [rows]]
//   last (default): since the last prompt the user typed
//   session:        the whole session
//   all:            every session together, plus a ranking by cost (20 rows unless given)
//   --card: adds the report as an HTML card, with instructions for Claude to show it in the chat
// Reads the session transcripts in ~/.claude/projects (or $CLAUDE_CONFIG_DIR/projects). Read-only.

'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const PRICING = require('./pricing.json');

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PROJECTS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const LAST_WORDS = ['', 'last', 'prompt', 'letzter', 'letzten', 'letztes', 'letzte', 'zuletzt'];
const SESSION_WORDS = ['session', 'sitzung', 'ganz', 'ganze', 'gesamt', 'full'];
const ALL_WORDS = ['all', 'alle', 'alles', 'rangliste', 'ranking', 'top'];
const ALL_FILLERS = ['session', 'sessions', 'sitzungen', 'und', 'von', 'liste'];
const RANKING_ROWS = 20;

// ---------- pricing ----------

// "us.anthropic.claude-opus-4-5-20251101[1m]" -> "claude-opus-4-5"
function modelKey(model) {
  const m = String(model || '').match(/claude-[a-z0-9-]+/);
  return m ? m[0].replace(/-\d{8}$/, '') : String(model || '');
}

// Cost of one API attempt, split by token type. Returns null when the model has no known price.
function priceUsage(model, u, speed, geo) {
  const base = PRICING.models[modelKey(model)];
  if (!base) return null;
  const t = tokensOf(u);
  const promptTokens = t.input + t.write5m + t.write1h + t.read;
  const rate = base.longPrompt && promptTokens > base.longPrompt.over ? base.longPrompt : base;
  const factor = (speed === 'fast' ? PRICING.fastMultiplier : 1) * (geo === 'us' ? PRICING.usGeoMultiplier : 1) / 1e6;
  return {
    output: t.output * rate.output * factor,
    input: t.input * rate.input * factor,
    write: (t.write5m * PRICING.cacheWrite5m + t.write1h * PRICING.cacheWrite1h) * rate.input * factor,
    read: t.read * rate.cacheRead * factor,
  };
}

function tokensOf(u) {
  const c = u.cache_creation || {};
  const total = u.cache_creation_input_tokens || 0;
  const write1h = c.ephemeral_1h_input_tokens || 0;
  return {
    output: u.output_tokens || 0,
    thinking: (u.output_tokens_details && u.output_tokens_details.thinking_tokens) || 0,
    input: u.input_tokens || 0,
    write1h,
    write5m: Math.max(total - write1h, c.ephemeral_5m_input_tokens || 0),
    read: u.cache_read_input_tokens || 0,
  };
}

// One response can contain several billed attempts (advisor, fallback, compaction). Then
// usage.iterations lists all of them and the top-level counts cover only the last one.
function attemptsOf(model, u) {
  const list = Array.isArray(u.iterations) ? u.iterations : [];
  if (list.length < 2) return [{ model, usage: u }];
  return list.map((it) => ({ model: it.model || model, usage: it }));
}

// ---------- transcript ----------

function findSessionFiles(id) {
  const main = [];
  const extra = [];
  for (const project of listDir(PROJECTS)) {
    if (!project.isDirectory()) continue;
    const dir = path.join(PROJECTS, project.name);
    const file = path.join(dir, id + '.jsonl');
    if (fs.existsSync(file)) main.push(file);
    walk(path.join(dir, id, 'subagents'), extra);
  }
  return { main, extra };
}

// Every session on this computer, oldest first: [{ id, main, extra }]
function allSessions() {
  const sessions = new Map();
  const get = (id) => {
    if (!sessions.has(id)) sessions.set(id, { id, main: [], extra: [], born: Infinity });
    return sessions.get(id);
  };
  for (const project of listDir(PROJECTS)) {
    if (!project.isDirectory()) continue;
    const dir = path.join(PROJECTS, project.name);
    for (const e of listDir(dir)) {
      const id = e.name.replace(/\.jsonl$/, '');
      if (!SESSION_ID.test(id)) continue;
      if (e.isDirectory()) {
        const extra = [];
        walk(path.join(dir, id, 'subagents'), extra);
        if (extra.length) get(id).extra.push(...extra);
      } else if (e.name.endsWith('.jsonl')) {
        const file = path.join(dir, e.name);
        const stat = fs.statSync(file);
        const session = get(id);
        session.main.push(file);
        session.born = Math.min(session.born, stat.birthtimeMs || stat.mtimeMs);
      }
    }
  }
  return [...sessions.values()].sort((a, b) => a.born - b.born);
}

function newestSession() {
  const dir = path.join(PROJECTS, process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  let best = null;
  for (const e of listDir(dir)) {
    if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
    const mtime = fs.statSync(path.join(dir, e.name)).mtimeMs;
    if (!best || mtime > best.mtime) best = { id: e.name.slice(0, -6), mtime };
  }
  return best && best.id;
}

function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

function walk(dir, out) {
  for (const e of listDir(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.jsonl(\.record)?$/.test(e.name) && e.name !== 'journal.jsonl') out.push(p);
  }
}

async function eachRecord(file, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!/"(assistant|user|queued_command|model_call|derived-from|custom-title|ai-title)"/.test(line)) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; } // the last line can be half written
    fn(o);
  }
}

const NOISE = /^\s*(\[Request interrupted|<local-command-|<bash-)/;
const isBuildX = (text) => /<command-name>\/(buildx:)?buildx<\/command-name>|^\s*\/buildx(\s|$)/i.test(text);

// Text of a record that the user (or a notification, peer, agent) sent, or null for anything else.
function promptText(o) {
  if (o.type === 'attachment' && o.attachment && o.attachment.type === 'queued_command') {
    return contentText(o.attachment.prompt);
  }
  if (o.type !== 'user' || !o.message || o.isCompactSummary) return null;
  if (o.isMeta && !o.origin) return null;
  if (isToolResult(o)) return null;
  const text = contentText(o.message.content);
  if (NOISE.test(text)) return null;
  // Built-in commands such as /model start with <command-name> and do no work of their own.
  if (/^\s*<command-name>/.test(text) && !isBuildX(text)) return null;
  return text;
}

function isToolResult(o) {
  const c = o.message.content;
  return Array.isArray(c) && c.some((b) => b.type === 'tool_result');
}

function contentText(c) {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

function isHuman(o) {
  const origin = o.type === 'attachment' ? o.attachment.origin : o.origin;
  return origin ? origin.kind === 'human' : o.type === 'user';
}

// Reads one transcript file into `data`: API calls, prompts, and the time spans in which work ran.
async function readTranscript(file, data, isMain) {
  let turn = null;
  let callStart = null;
  const closeTurn = () => { if (turn && turn.end > turn.start) data.spans.push(turn); };

  await eachRecord(file, (o) => {
    if (o.type === 'derived-from') {
      if (isMain) for (const s of o.sessions || []) if (s.via === 'fork') data.forkedFrom.add(s.id);
      return;
    }
    if (o.type === 'custom-title' || o.type === 'ai-title') {
      if (isMain) data.title = o.customTitle || data.title || o.aiTitle;
      return;
    }
    const time = Date.parse(o.timestamp);
    if (!time) return;

    // Calls outside the conversation, for example the summary call of /compact.
    const call = o.attachment && o.attachment.type === 'model_call' ? o.attachment : null;
    if (call) {
      if (call.sent) callStart = { time, model: call.sent.model };
      if (call.came && callStart) {
        data.spans.push({ start: callStart.time, end: time, buildx: false });
        if (call.came.usage) {
          data.calls.set(call.came.requestId || o.uuid, {
            time, model: callStart.model, usage: call.came.usage, agent: false, buildx: false,
          });
        }
        callStart = null;
      }
      return;
    }

    const text = promptText(o);
    if (text !== null && o.type === 'attachment') {
      // Sent while Claude was working: a new prompt, but the work goes on without a break.
      if (isMain && isHuman(o)) data.prompts.push({ time, text });
      return;
    }
    if (text !== null) {
      closeTurn();
      const buildx = isBuildX(text);
      turn = { start: time, end: time, buildx, promptId: o.promptId };
      if (isMain && !buildx && isHuman(o)) data.prompts.push({ time, text });
      return;
    }
    const m = o.message;
    if (!m || (o.type !== 'assistant' && o.type !== 'user')) return;
    if (o.type === 'user' && !isToolResult(o)) {
      // Scheduled ticks and skill texts carry no origin. They start a new span, so that the idle
      // time before them is not counted. Summaries and local command output are no work at all.
      if (o.isMeta && !NOISE.test(contentText(m.content))) {
        closeTurn();
        const buildx = Boolean(turn && turn.buildx && turn.promptId === o.promptId);
        turn = { start: time, end: time, buildx, promptId: o.promptId };
      }
      return;
    }
    // Placeholder replies are written when a session is reopened, possibly days later.
    if (m.model === '<synthetic>') return;
    if (!turn) turn = { start: time, end: time, buildx: false };
    turn.end = Math.max(turn.end, time);

    if (o.type !== 'assistant' || !m.usage) return;
    // One response is stored as several lines with the same id; the last one has the final counts.
    const seen = data.calls.get(m.id);
    if (seen) seen.usage = m.usage;
    else data.calls.set(m.id, { time, model: m.model, usage: m.usage, agent: !isMain, buildx: turn.buildx });
  });
  closeTurn();
}

const newData = () => ({ calls: new Map(), spans: [], prompts: [], forkedFrom: new Set(), title: '' });

// A fork starts with a copy of the original conversation. Finds the copied calls and adds the
// subagents that the original session had started before the fork, because only it stores them.
async function addOriginal(parentId, data) {
  const files = findSessionFiles(parentId);
  const original = newData();
  for (const f of files.main) await readTranscript(f, original, true);
  const inherited = [];
  for (const [key, c] of data.calls) {
    if (!original.calls.has(key)) continue;
    c.usage = original.calls.get(key).usage; // some copies have all counts set to 0
    inherited.push(c);
  }
  if (!inherited.length) return [];
  const forkTime = Math.max(...inherited.map((c) => c.time));
  const agents = newData();
  for (const f of files.extra) await readTranscript(f, agents, false);
  for (const [key, c] of agents.calls) {
    if (c.time > forkTime || data.calls.has(key)) continue;
    data.calls.set(key, c);
    inherited.push(c);
  }
  return inherited;
}

// ---------- report ----------

function summarize(calls) {
  const s = {
    requests: 0, agentCost: 0, searches: 0, cost: 0,
    tokens: { output: 0, thinking: 0, input: 0, write: 0, read: 0 },
    costs: { output: 0, input: 0, write: 0, read: 0, search: 0 },
    models: new Map(), unknown: new Set(),
  };
  for (const call of calls) {
    s.requests++;
    const searches = (call.usage.server_tool_use && call.usage.server_tool_use.web_search_requests) || 0;
    s.searches += searches;
    let callCost = searches * PRICING.webSearchPerRequest;
    s.costs.search += callCost;
    for (const a of attemptsOf(call.model, call.usage)) {
      const t = tokensOf(a.usage);
      const key = modelKey(a.model);
      const row = s.models.get(key) || { tokens: 0, cost: 0 };
      s.models.set(key, row);
      s.tokens.output += t.output;
      s.tokens.thinking += t.thinking;
      s.tokens.input += t.input;
      s.tokens.write += t.write5m + t.write1h;
      s.tokens.read += t.read;
      row.tokens += t.output + t.input + t.write5m + t.write1h + t.read;
      const p = priceUsage(a.model, a.usage, call.usage.speed, call.usage.inference_geo);
      if (!p) { s.unknown.add(key); continue; }
      for (const k of Object.keys(p)) { s.costs[k] += p[k]; row.cost += p[k]; callCost += p[k]; }
    }
    s.cost += callCost;
    if (call.agent) s.agentCost += callCost;
  }
  s.total = s.tokens.output + s.tokens.input + s.tokens.write + s.tokens.read;
  return s;
}

// Total length of the spans; overlapping ones (parallel subagents) count once.
function workTime(spans) {
  let sum = 0;
  let end = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.end <= end) continue;
    sum += s.end - Math.max(s.start, end);
    end = s.end;
  }
  return sum;
}

const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, "'");
const usd = (n) => '$' + (n >= 1 || n === 0 ? n.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, "'") : n >= 0.01 ? n.toFixed(3) : n.toFixed(4));
const short = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' Mrd' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' Mio' : num(n));
const two = (n) => String(n).padStart(2, '0');

function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  const min = Math.round(s / 60);
  return `${num(Math.floor(min / 60))} h ${min % 60} min`;
}

function clock(ms, withDate) {
  const d = new Date(ms);
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return withDate ? `${d.getDate()}.${d.getMonth() + 1}. ${time}` : time;
}

function day(ms) {
  const d = new Date(ms);
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`;
}

function excerpt(text, max = 70) {
  const command = text.match(/<command-name>(.*?)<\/command-name>/);
  const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/);
  const plain = command
    ? `${command[1]} ${args ? args[1] : ''}`
    : text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').replace(/<[^>]*>/g, ' ');
  const line = plain.replace(/[`*_|[\]]/g, '').replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length > max ? chars.slice(0, max).join('').trim() + '…' : line;
}

function timeLine(spans, from) {
  const end = Math.max(from, ...spans.map((x) => x.end));
  const otherDay = new Date(from).toDateString() !== new Date(end).toDateString();
  return `${duration(workTime(spans))} (${clock(from, otherDay)} bis ${clock(end, otherDay)}, total ${duration(end - from)})`;
}

function report({ title, s, time, notes }) {
  const unpriced = s.unknown.size ? ' (unvollständig)' : '';
  const out = [
    `**${BRAND}: ${title}**`,
    '',
    `- **Arbeitszeit:** ${time}`,
    `- **API-Kosten:** ${usd(s.cost)}${unpriced}`,
    `- **Tokens:** ${num(s.total)}, davon ${num(s.tokens.output)} von Claude geschrieben`,
    '',
    '| | Tokens | Kosten |',
    '|---|---:|---:|',
    `| Output (davon ${num(s.tokens.thinking)} Denken) | ${num(s.tokens.output)} | ${usd(s.costs.output)} |`,
    `| Input neu | ${num(s.tokens.input)} | ${usd(s.costs.input)} |`,
    `| Cache geschrieben | ${num(s.tokens.write)} | ${usd(s.costs.write)} |`,
    `| Cache gelesen | ${num(s.tokens.read)} | ${usd(s.costs.read)} |`,
  ];
  if (s.searches) out.push(`| Websuche (${num(s.searches)}×) | | ${usd(s.costs.search)} |`);
  out.push(`| **Total** | **${num(s.total)}** | **${usd(s.cost)}** |`, '');

  const models = [...s.models.entries()].sort((a, b) => b[1].cost - a[1].cost);
  const names = models.map(([name, m]) => {
    if (s.unknown.has(name)) return `${name} (${num(m.tokens)} Tokens, kein Preis bekannt)`;
    return models.length > 1 ? `${name} ${usd(m.cost)}` : name;
  });
  out.push(`${num(s.requests)} API-Anfragen, Modell: ${names.join(', ')}.`);
  if (s.agentCost) out.push(`Davon Subagents: ${usd(s.agentCost)}.`);
  out.push(...notes);
  out.push(`Listenpreise von Anthropic, Stand ${PRICING.checked}. Hintergrund-Aufrufe von Claude Code stehen nicht im Transcript und fehlen, real wären es meist ein paar Prozent mehr.`);
  return out.join('\n');
}

const html = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const BRAND = 'BuildX Plugin by Convergent';
const COLORS = { output: '#f47230', write: '#6a4ce2', read: '#00b894', input: '#257de0', search: '#ee7fac' };
const MEDALS = ['#f2a600', '#9aa3ad', '#b87333']; // places 1 to 3

// The report as a small HTML fragment for Claude's show_widget tool. Claude has to repeat it, so it
// stays short: a script draws the bars from compact data.
function card({ title, s, work, rows = [], currentId }) {
  const tile = (icon, color, label, value) => `<div style="background:${color}22;border-radius:8px;padding:12px 14px">`
    + `<div style="font-size:13px;color:var(--text-secondary)"><i class="ti ti-${icon}" style="color:${color};font-size:16px;vertical-align:-2px" aria-hidden="true"></i> ${label}</div>`
    + `<div style="font-size:24px;font-weight:500">${value}</div></div>`;
  const parts = [['Output', 'output'], ['Cache geschrieben', 'write'], ['Cache gelesen', 'read'], ['Input neu', 'input']];
  if (s.searches) parts.push(['Websuche', 'search']);
  // Each row: label, bar width in percent, cost, color, extra column.
  const bars = (list) => {
    const max = Math.max(...list.map((x) => x.cost)) || 1;
    return list.map((x) => [x.label, Math.max(1, Math.round((100 * x.cost) / max)), usd(x.cost), x.color, x.extra]);
  };
  const share = (cost) => {
    const percent = (100 * cost) / (s.cost || 1);
    return percent > 0 && percent < 1 ? '<1 %' : `${Math.round(percent)} %`;
  };
  const data = [bars(parts.map(([label, key]) => ({ label, cost: s.costs[key], color: COLORS[key], extra: share(s.costs[key]) })))];
  if (rows.length) {
    data.push(bars(rows.map((r, i) => ({
      label: `${i + 1}. ${r.title}${r.id === currentId ? ' (diese)' : ''}`, cost: r.cost, color: MEDALS[i] || '#257de0', extra: duration(r.work),
    }))));
  }
  const stack = parts.filter(([, key]) => s.costs[key] > 0)
    .map(([, key]) => `<div style="flex:${((100 * s.costs[key]) / s.cost).toFixed(1)};background:${COLORS[key]}"></div>`).join('');
  const models = [...s.models.keys()].map((m) => m.replace('claude-', ''));
  const foot = `${num(s.requests)} API-Anfragen, ${models.length > 3 ? `${models.length} Modelle` : models.join(', ')}${s.unknown.size ? ', Kosten unvollständig' : ''}`;
  return `<h2 class="sr-only">BuildX: ${html(title)}, ${usd(s.cost)}</h2>`
    + '<div style="background:var(--surface-2);border:0.5px solid var(--border);border-radius:12px;padding:1rem 1.25rem">'
    + `<div style="font-size:16px;font-weight:500"><i class="ti ti-receipt" style="color:${COLORS.output};font-size:20px;vertical-align:-3px" aria-hidden="true"></i> ${BRAND}</div>`
    + `<div style="font-size:13px;color:var(--text-secondary);margin:2px 0 14px">${html(title)}</div>`
    + `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px">${tile('clock', COLORS.input, 'Arbeitszeit', duration(work))}${tile('coin', COLORS.output, 'API-Kosten', usd(s.cost))}${tile('stack-2', COLORS.write, 'Tokens', short(s.total))}</div>`
    + `<div style="display:flex;gap:2px;height:16px;margin-top:16px;border-radius:4px;overflow:hidden">${stack}</div>`
    + '<div id="bx"></div>'
    + `<div style="font-size:12px;color:var(--text-secondary);margin-top:12px">${html(foot)}</div></div>`
    + `<script>${JSON.stringify(data).replace(/</g, '\\u003c')}.forEach((l,i)=>{const b=document.createElement('div');b.style.cssText='margin-top:10px;font-size:13px'+(i?';border-top:0.5px solid var(--border);padding-top:10px':'');for(const [n,w,c,k,t] of l){const r=document.createElement('div');r.style.cssText='display:grid;grid-template-columns:10px minmax(0,5fr) minmax(0,4fr) 84px 76px;gap:10px;align-items:center;padding:4px 0';const x=(v,s)=>{const e=document.createElement('span');e.textContent=v;e.style.cssText=s;r.append(e);return e};x('','height:10px;border-radius:3px;background:'+k);x(n,'overflow:hidden;text-overflow:ellipsis;white-space:nowrap');const e=x('','height:12px;border-radius:0 4px 4px 0;background:'+k+';width:'+w+'%');matchMedia('(prefers-reduced-motion:reduce)').matches||e.animate([{width:0},{width:w+'%'}],{duration:700,easing:'ease-out'});x(t,'text-align:right;color:var(--text-secondary)');x(c,'text-align:right');b.append(r)}bx.append(b)})</script>`;
}

// What Claude gets to read when the report is shown as a card.
function withInstructions({ text, cardHtml }) {
  if (!cardHtml) return `Print only this text to the user, unchanged:\n\n${text}`;
  return [
    'This is a finished BuildX report, as a card and as text. Show it to the user as the card:',
    '1. Call the tool mcp__visualize__show_widget once. If it is deferred, load it with ToolSearch first. The card already follows the design rules, so do not call read_me.',
    '   title: "buildx_report", loading_messages: ["Kassenzettel wird gedruckt"], widget_code: everything between <card> and </card>, unchanged.',
    '2. Write nothing else: no text before or after the card, and do not repeat the numbers.',
    'Only if that tool does not exist or fails, print everything between <text> and </text> unchanged, as normal markdown.',
    '',
    `<card>${cardHtml}</card>`,
    '',
    `<text>\n${text}\n</text>`,
  ].join('\n');
}

// The time a fork worked itself: only spans with a call of its own, from the last copied call on.
function ownSpans(spans, calls, copiedUntil) {
  return spans
    .filter((x) => calls.some((c) => c.time >= x.start && c.time <= x.end))
    .map((x) => ({ start: Math.max(x.start, copiedUntil), end: x.end }));
}

function ranking(rows, limit, currentId) {
  const shown = rows.slice(0, limit);
  const out = [
    `**Rangliste nach Kosten${rows.length > shown.length ? ` (Top ${shown.length} von ${num(rows.length)})` : ''}**`,
    '',
    '| # | Session | Start | Kosten | Tokens | Arbeitszeit |',
    '|---:|---|---|---:|---:|---:|',
  ];
  shown.forEach((r, i) => {
    const current = r.id === currentId ? ' **(diese)**' : '';
    out.push(`| ${i + 1} | ${r.title}${current} | ${day(r.from)} | ${usd(r.cost)} | ${short(r.tokens)} | ${duration(r.work)} |`);
  });
  const rest = rows.slice(limit);
  if (rest.length) {
    const sum = (key) => rest.reduce((a, r) => a + r[key], 0);
    out.push(`| | Übrige ${num(rest.length)} Sessions | | ${usd(sum('cost'))} | ${short(sum('tokens'))} | ${duration(sum('work'))} |`);
    const place = rows.findIndex((r) => r.id === currentId);
    if (place >= limit) out.push('', `Diese Session liegt auf Platz ${num(place + 1)}.`);
    out.push('', `Alle anzeigen: \`/BuildX all ${rows.length}\``);
  }
  return out.join('\n');
}

// Totals and ranking of every session. A fork repeats calls of its original session; they count
// once, for the original, because sessions are read from oldest to newest.
async function reportAll(limit, currentId) {
  const counted = new Map();
  const rows = [];
  for (const { id, main, extra } of allSessions()) {
    const data = newData();
    for (const f of main) await readTranscript(f, data, true);
    for (const f of extra) await readTranscript(f, data, false);
    let copiedUntil = 0;
    const calls = [];
    for (const [key, c] of data.calls) {
      if (counted.has(key)) { copiedUntil = Math.max(copiedUntil, c.time); continue; }
      counted.set(key, c);
      calls.push(c);
    }
    if (!calls.length) continue;
    const s = summarize(calls);
    const firstPrompt = data.prompts.length ? data.prompts[0].text : '';
    rows.push({
      id,
      title: excerpt(data.title || firstPrompt, 50) || 'Ohne Titel',
      from: calls.reduce((a, c) => Math.min(a, c.time), Infinity),
      cost: s.cost,
      tokens: s.total,
      work: workTime(copiedUntil ? ownSpans(data.spans, calls, copiedUntil) : data.spans),
    });
  }
  if (!rows.length) return { text: 'BuildX: Es gibt noch keine Session mit API-Anfragen.' };
  rows.sort((a, b) => b.cost - a.cost);
  const from = rows.reduce((a, r) => Math.min(a, r.from), Infinity);
  const work = rows.reduce((a, r) => a + r.work, 0);
  const title = `alle ${num(rows.length)} Sessions`;
  const s = summarize(counted.values());
  const total = report({
    title,
    s,
    time: `${duration(work)}, alle Sessions zusammengezählt (seit ${day(from)})`,
    notes: [],
  });
  return {
    text: `${total}\n\n${ranking(rows, limit, currentId)}`,
    cardHtml: card({ title, s, work, rows: rows.slice(0, limit), currentId }),
  };
}

// ---------- main ----------

function parseArgs(argv) {
  const rest = [];
  let session = '';
  let asCard = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--session') session = argv[++i] || '';
    else if (argv[i] === '--card') asCard = true;
    else rest.push(argv[i]);
  }
  const words = rest.join(' ').toLowerCase().split(/[\s,]+/).filter(Boolean);
  const names = words.filter((w) => !/^\d+$/.test(w));
  const numbers = words.filter((w) => /^\d+$/.test(w));
  let mode = null;
  if (numbers.length < 2 && names.some((w) => ALL_WORDS.includes(w)) && names.every((w) => ALL_WORDS.includes(w) || ALL_FILLERS.includes(w))) mode = 'all';
  else if (words.every((w) => LAST_WORDS.includes(w))) mode = 'last';
  else if (words.every((w) => SESSION_WORDS.includes(w))) mode = 'session';
  return { session, asCard, mode, rows: Number(numbers[0]) || RANKING_ROWS, input: rest.join(' ').trim() };
}

async function buildReport({ session, mode, rows, input }) {
  if (!mode) {
    return { text: `BuildX kennt "${excerpt(input)}" nicht. Erlaubt: \`/BuildX last\` (seit letztem Prompt), \`/BuildX session\` (ganze Session) oder \`/BuildX all\` (alle Sessions mit Rangliste).` };
  }
  const notes = [];
  let id = [session, process.env.CLAUDE_CODE_SESSION_ID].find((x) => SESSION_ID.test(x || ''));
  if (mode === 'all') return reportAll(rows, id);
  if (!id) {
    id = newestSession();
    notes.push('Session-ID nicht erhalten, darum die neueste Session dieses Ordners genommen.');
  }
  const files = id ? findSessionFiles(id) : { main: [], extra: [] };
  if (!files.main.length) {
    return { text: 'BuildX: Für diese Session gibt es noch kein Transcript.' };
  }

  const data = newData();
  for (const f of files.main) await readTranscript(f, data, true);
  for (const f of files.extra) await readTranscript(f, data, false);

  if (mode === 'session') {
    if (!data.calls.size) return { text: 'BuildX: In dieser Session gab es noch keine API-Anfrage.' };
    const inherited = new Set();
    for (const parent of data.forkedFrom) {
      if (parent !== id) for (const c of await addOriginal(parent, data)) inherited.add(c);
    }
    if (inherited.size) {
      notes.push(`Diese Session ist ein Fork: ${usd(summarize(inherited).cost)} davon stammen aus der Original-Session.`);
    }
    const calls = [...data.calls.values()];
    const from = Math.min(...calls.map((c) => c.time), ...data.spans.map((x) => x.start));
    const s = summarize(calls);
    return {
      text: report({ title: 'ganze Session', s, time: timeLine(data.spans, from), notes }),
      cardHtml: card({ title: 'ganze Session', s, work: workTime(data.spans) }),
    };
  }

  // The last prompt is the newest one that Claude has worked on; /BuildX itself never counts.
  const work = [...data.calls.values()].filter((c) => !c.buildx);
  const prompt = data.prompts.reverse().find((p) => work.some((c) => c.time >= p.time));
  if (!prompt) return { text: 'BuildX: Seit dem letzten Prompt gab es noch keine API-Anfrage.' };
  const spans = data.spans
    .filter((x) => !x.buildx && x.end > prompt.time)
    .map((x) => ({ start: Math.max(x.start, prompt.time), end: x.end }));
  const title = `seit letztem Prompt („${excerpt(prompt.text)}“)`;
  const s = summarize(work.filter((c) => c.time >= prompt.time));
  return {
    text: report({ title, s, time: timeLine(spans, prompt.time), notes }),
    cardHtml: card({ title, s, work: workTime(spans) }),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = await buildReport(args);
  console.log(args.asCard ? withInstructions(result) : result.text);
}

if (require.main === module) {
  main().catch((e) => { console.log(`BuildX-Fehler: ${e.message}`); });
}
module.exports = { newData, addOriginal, readTranscript, summarize, workTime, findSessionFiles, promptText, parseArgs };
