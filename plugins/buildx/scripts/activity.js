'use strict';
// Messages, tools, commands and code of all sessions. Tokens and costs come from buildx.js.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { isMainThread, parentPort, workerData } = require('worker_threads');

// ---------- helpers ----------
const inc = (map, k, v = 1) => map.set(k, (map.get(k) || 0) + v);
const top = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
const fmt = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+$)/g, "'");
const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dayCH = (k) => { const [y, m, d] = k.split('-'); return `${Number(d)}.${Number(m)}.${y}`; };
const EMOJI = /\p{Extended_Pictographic}/gu;
const oneLine = (s, n) => s.replace(/\s+/g, ' ').trim().slice(0, n);

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// ---------- state ----------
const seenUuid = new Set();
const S = new Map(); // session id -> stats
const sess = (id) => {
  if (!S.has(id)) S.set(id, { msgs: 0 });
  return S.get(id);
};

const tools = new Map(), mcp = new Map(), agents = new Map(), skills = new Map(), slash = new Map();
const bash = new Map(), ps = new Map(), ext = new Map(), extLines = new Map(), fileEdits = new Map();
const files = new Set(), folders = new Set(), domains = new Map(), errTypes = new Map();
let toolTotal = 0, errors = 0, rejected = 0, commits = 0, pushes = 0, webSearch = 0, workflows = 0, imgRead = 0;
let subagents = 0, compacts = 0, interrupts = 0, sizeBytes = 0;
// user
let uMsgs = 0, uChars = 0, uWords = 0, uImgs = 0, uDe = 0, uEn = 0, uOneWord = 0, uQuestions = 0, uThanks = 0, uCaps = 0, uLongest = 0;
let uFirst = null;
const uTop = new Map(), uEmoji = new Map(), uDay = new Map(), uKw = new Map();
const lateNight = [];
const KW = ['mach', 'bro', 'leg los', 'krass', 'geil', 'bitte', 'warum', 'fehler', 'chill', 'digga', 'sorry', 'lol', 'wtf'];
const DE = new Set('ich du das ist nicht und der die mach wie noch auch was es ein'.split(' '));
const EN = new Set('the is and you it make what this to of how can'.split(' '));
// claude
let cTexts = 0, cChars = 0, cLongest = 0, cLongestDay = '', cThinking = 0, cQuestions = 0;
const cEmoji = new Map(), cOpen = new Map();
const PHRASES = ['fertig', 'ehrlich', 'funktioniert', 'perfekt', 'nicht getestet', 'leider', 'sorry', 'mein fehler', 'du hast recht', 'entschuldig', 'wild', 'lowkey', 'digga', 'no cap'];
const cPhrase = new Map(PHRASES.map((p) => [p, 0]));
// turns
const turnDur = [], toolsPerTurn = [];

// ---------- per line ----------
function handle(d, ctx) {
  if (d.uuid) {
    if (seenUuid.has(d.uuid)) return;
    seenUuid.add(d.uuid);
  }
  const s = sess(ctx.sid);
  const ts = d.timestamp;
  if (!ts) return;
  const t = new Date(ts);
  const ms = t.getTime();
  if (Number.isNaN(ms)) return;
  const m = d.message && typeof d.message === 'object' ? d.message : null;
  if (!m) return;
  const c = m.content;
  if (d.isCompactSummary) { compacts++; return; }
  if (d.cwd) folders.add(d.cwd.toLowerCase());

  if (d.type === 'user') {
    let text = typeof c === 'string' ? c : '';
    if (Array.isArray(c)) {
      for (const x of c) {
        if (!x || typeof x !== 'object') continue;
        if (x.type === 'text') text += x.text || '';
        if (x.type === 'image' && !ctx.sub && !d.isMeta) uImgs++;
        if (x.type === 'tool_result' && x.is_error) {
          errors++;
          const r = typeof x.content === 'string' ? x.content : JSON.stringify(x.content || '');
          if (r.includes("doesn't want to proceed")) rejected++;
          inc(errTypes, oneLine(r.split('\n')[0], 60).replace(/\d+/g, 'N'));
        }
      }
    }
    if (text.includes('[Request interrupted by user')) interrupts++;
    if (!ctx.sub) {
      for (const mm of text.matchAll(/<command-name>(.*?)<\/command-name>/g)) inc(slash, mm[1].trim().replace(/^\/?/, '/'));
    }
    if (!ctx.sub && !d.isMeta && typeof c === 'string' && c.trim() && !c.startsWith('<') && !/^\/(buildx|ultracore)\b/i.test(c)) {
      // a real message typed by the user: closes the previous turn
      if (ctx.turnStart && ctx.lastAssistant && ctx.lastAssistant > ctx.turnStart) {
        const dur = (ctx.lastAssistant - ctx.turnStart) / 1000;
        if (dur < 6 * 3600) { turnDur.push(dur); }
      }
      if (ctx.turnStart) toolsPerTurn.push(ctx.turnTools);
      ctx.turnStart = ms; ctx.lastAssistant = 0; ctx.turnTools = 0;

      const str = c.trim();
      const low = str.toLowerCase();
      const words = low.match(/[\p{L}\p{N}]+/gu) || [];
      uMsgs++; s.msgs++; uChars += str.length; uWords += words.length;
      if (str.length > uLongest) uLongest = str.length;
      if (!uFirst || ms < uFirst.ms) uFirst = { ms, text: oneLine(str, 90) };
      inc(uTop, oneLine(low, 40));
      inc(uDay, dayKey(t));
      let de = 0, en = 0;
      for (const w of words) { if (DE.has(w)) de++; if (EN.has(w)) en++; }
      if (de > en) uDe++; else if (en > de) uEn++;
      if (words.length <= 1) uOneWord++;
      if (str.endsWith('?')) uQuestions++;
      if (/\b(danke|thanks|thx|merci)\b/.test(low)) uThanks++;
      const upp = (str.match(/\p{Lu}/gu) || []).length;
      if (upp > 10 && str === str.toUpperCase()) uCaps++;
      for (const k of KW) if (low.includes(k)) inc(uKw, k);
      for (const e of str.match(EMOJI) || []) inc(uEmoji, e);
      const h = t.getHours();
      if (h >= 0 && h < 6) lateNight.push(`${pad2(h)}:${pad2(t.getMinutes())}`);
    }
    return;
  }

  if (d.type !== 'assistant') return;
  if (!ctx.sub && ctx.turnStart) ctx.lastAssistant = ms;

  if (!Array.isArray(c)) return;
  for (const x of c) {
    if (!x || typeof x !== 'object') continue;
    if (x.type === 'thinking' && !ctx.sub) cThinking++;
    if (x.type === 'text' && !ctx.sub) {
      const txt = x.text || '';
      if (!txt.trim()) continue;
      cTexts++; cChars += txt.length;
      if (txt.length > cLongest) { cLongest = txt.length; cLongestDay = dayKey(t); }
      if (txt.trimEnd().endsWith('?')) cQuestions++;
      const low = txt.toLowerCase();
      for (const p of PHRASES) { let i = 0, n = 0; while ((i = low.indexOf(p, i)) !== -1) { n++; i += p.length; } cPhrase.set(p, cPhrase.get(p) + n); }
      for (const e of txt.match(EMOJI) || []) inc(cEmoji, e);
      const first = (low.trim().split(/\s+/)[0] || '').replace(/[^\p{L}]/gu, '');
      if (first) inc(cOpen, first);
    }
    if (x.type !== 'tool_use') continue;
    const n = x.name || '';
    const i = x.input || {};
    toolTotal++; inc(tools, n);
    if (!ctx.sub) ctx.turnTools++;
    if (n.startsWith('mcp__')) inc(mcp, n.split('__')[1]);
    if (n === 'Agent' || n === 'Task') inc(agents, i.subagent_type || 'general-purpose');
    if (n === 'Skill' && i.skill) inc(skills, i.skill);
    if (n === 'WebSearch') webSearch++;
    if (n === 'Workflow') workflows++;
    if (n === 'Read' && /\.(png|jpe?g|webp|gif)$/i.test(i.file_path || '')) imgRead++;
    if ((n === 'Write' || n === 'Edit' || n === 'MultiEdit') && i.file_path) {
      const fp = i.file_path;
      files.add(fp.toLowerCase());
      const e = path.extname(fp).toLowerCase() || '(ohne)';
      inc(ext, e); inc(fileEdits, path.basename(fp));
      let body = i.content || i.new_string || '';
      if (Array.isArray(i.edits)) body = i.edits.map((q) => q.new_string || '').join('\n');
      inc(extLines, e, body.split('\n').length);
    }
    const url = i.url || '';
    if (/^https?:\/\//.test(url)) { try { inc(domains, new URL(url).host); } catch {} }
    const cmd = typeof i.command === 'string' ? i.command : '';
    if (cmd) {
      commits += (cmd.match(/git commit/g) || []).length;
      pushes += (cmd.match(/git push/g) || []).length;
      if (n === 'Bash' || n === 'PowerShell') {
        // drop heredoc bodies so their lines are not counted as commands
        const shell = cmd.replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(?=\n|$)/g, '');
        for (const part of shell.split(/&&|\|\||;|\||\n/)) {
          const w0 = (part.trim().split(/\s+/)[0] || '').replace(/^["'(]+|["')]+$/g, '');
          if (!/^[\p{L}][\p{L}\p{N}._\-\\/:]*$/u.test(w0) || w0 === 'EOF') continue;
          const name = w0.split(/[\\/]/).pop();
          if (!name || ['cd', 'Set-Location', 'echo', 'export', 'then', 'do', 'done', 'fi', 'else', 'const', 'let', 'var', 'return', 'if', 'for', 'while', 'import', 'from', 'def', 'print'].includes(name)) continue;
          inc(n === 'Bash' ? bash : ps, name);
        }
      }
    }
  }
}

async function readFile(file) {
  const norm = file.split(path.sep).join('/');
  const sub = norm.includes('/subagents/');
  const parts = norm.split('/');
  const sid = sub ? parts[parts.length - 3] : path.basename(file, '.jsonl');
  if (sub) subagents++;
  const ctx = { sid, sub, turnStart: 0, lastAssistant: 0, turnTools: 0 };
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    handle(d, ctx);
  }
  if (!sub && ctx.turnStart) {
    if (ctx.lastAssistant > ctx.turnStart) {
      const dur = (ctx.lastAssistant - ctx.turnStart) / 1000;
      if (dur < 6 * 3600) { turnDur.push(dur); }
    }
    toolsPerTurn.push(ctx.turnTools);
  }
}

// ---------- result ----------
// Sections for the dashboard: facts are [label, value], bars are { title, items: [label, count] }.
function result() {
  const tpt = toolsPerTurn.length ? toolsPerTurn.reduce((a, b) => a + b, 0) / toolsPerTurn.length : 0;
  const sorted = [...turnDur].sort((a, b) => a - b);
  const longest = sorted[sorted.length - 1] || 0;
  const uTok = uChars / 3.75;
  const items = (map, n) => top(map, n);
  const userDay = top(uDay, 1)[0];
  const sections = [
    {
      title: 'Du',
      facts: [
        ['Nachrichten', fmt(uMsgs)], ['Wörter', fmt(uWords)], ['Zeichen', fmt(uChars)], ['Tokens (geschätzt)', fmt(uTok)],
        ['Längste Nachricht', `${fmt(uLongest)} Zeichen`], ['Bilder eingefügt', fmt(uImgs)],
        ['Deutsch / Englisch (grob)', `${fmt(uDe)} / ${fmt(uEn)}`], ['Ein-Wort-Nachrichten', fmt(uOneWord)],
        ['Fragen', fmt(uQuestions)], ['„danke“', fmt(uThanks)], ['Komplett in CAPS', fmt(uCaps)],
        ['Claude unterbrochen', `${fmt(interrupts)}×`], ['Tool-Aufrufe abgelehnt', `${fmt(rejected)}×`], ['Kontext komprimiert', `${fmt(compacts)}×`],
        ['Meiste Nachrichten an einem Tag', userDay ? `${fmt(userDay[1])} (${dayCH(userDay[0])})` : '0'],
        ['Nachrichten nachts (0 bis 6 Uhr)', `${fmt(lateNight.length)}${lateNight.length ? `, späteste ${lateNight.sort().pop()}` : ''}`],
        ['Erste Nachricht', uFirst ? `„${uFirst.text}“ (${dayCH(dayKey(new Date(uFirst.ms)))})` : ''],
      ],
      bars: [
        { title: 'Häufigste Nachrichten', items: items(uTop, 8) },
        { title: 'Deine Wörter', items: items(uKw, 10) },
        { title: 'Deine Emojis', items: items(uEmoji, 8) },
      ],
    },
    {
      title: 'Claude',
      facts: [
        ['Textantworten', fmt(cTexts)], ['Schnitt pro Antwort', `${fmt(cChars / Math.max(1, cTexts))} Zeichen`],
        ['Längste Antwort', `${fmt(cLongest)} Zeichen${cLongestDay ? ` (${dayCH(cLongestDay)})` : ''}`],
        ['Thinking-Blöcke', fmt(cThinking)], ['Antworten mit Frage am Ende', fmt(cQuestions)],
        ['Tool-Aufrufe pro Nachricht', `${tpt.toFixed(1)}, Rekord ${fmt(toolsPerTurn.reduce((a, b) => Math.max(a, b), 0))}`],
        ['Antwortzeit (Median)', `${fmt(sorted[Math.floor(sorted.length / 2)] || 0)} s`],
        ['Längster Auftrag', `${Math.floor(longest / 3600)} h ${Math.floor((longest % 3600) / 60)} min`],
        ['Sichtbarer Text pro Token von dir', `${uTok ? (cChars / 3.75 / uTok).toFixed(1) : 0} Tokens`],
      ],
      bars: [
        { title: 'Das sagt Claude', items: top(cPhrase, 14).filter((x) => x[1]) },
        { title: 'Claudes Emojis', items: items(cEmoji, 8) },
        { title: 'Häufigste erste Wörter', items: items(cOpen, 8) },
      ],
    },
    {
      title: 'Tools',
      facts: [['Tool-Aufrufe', fmt(toolTotal)], ['Fehler', fmt(errors)], ['Workflows', fmt(workflows)], ['Websuchen', fmt(webSearch)], ['Bilder angeschaut', fmt(imgRead)]],
      bars: [
        { title: 'Meistgenutzte Tools', items: items(tools, 10) },
        { title: 'Häufigste Fehler', items: items(errTypes, 4) },
        { title: 'MCP-Server', items: top(mcp, 8).map(([k, v]) => [/^[0-9a-f-]{36}$/.test(k) ? `Connector ${k.slice(0, 8)}` : k, v]) },
        { title: 'Subagent-Typen', items: items(agents, 6) },
        { title: 'Skills', items: items(skills, 8) },
        { title: 'Websites', items: items(domains, 8) },
      ],
    },
    {
      title: 'Code und Befehle',
      facts: [
        ['Zeilen geschrieben', fmt([...extLines.values()].reduce((a, b) => a + b, 0))], ['Verschiedene Dateien', fmt(files.size)],
        ['Ordner', fmt(folders.size)], ['Git-Commits', fmt(commits)], ['Git-Pushes', fmt(pushes)],
      ],
      bars: [
        { title: 'Zeilen nach Dateityp', items: items(extLines, 8) },
        { title: 'Meistbearbeitete Dateien', items: items(fileEdits, 6) },
        { title: 'Slash-Commands', items: items(slash, 10) },
        { title: 'Bash', items: items(bash, 10) },
        { title: 'PowerShell', items: items(ps, 6) },
      ],
    },
  ];
  return {
    sections,
    messages: Object.fromEntries([...S].map(([id, s]) => [id, s.msgs])),
    totals: { userMessages: uMsgs, userTokens: uTok, subagents, sizeBytes, toolTotal, lines: [...extLines.values()].reduce((a, b) => a + b, 0) },
  };
}

async function collectActivity(root) {
  const stats = [];
  for (const f of walk(root, [])) {
    try { const st = fs.statSync(f); stats.push({ f, born: st.birthtimeMs || st.mtimeMs, size: st.size }); } catch {}
  }
  // Oldest file first: forks and resumed sessions copy lines with the same uuid, so those lines stay
  // with the original session.
  stats.sort((a, b) => a.born - b.born);
  for (const { f, size } of stats) { sizeBytes += size; await readFile(f); }
  return result();
}

if (!isMainThread) collectActivity(workerData).then((r) => parentPort.postMessage(r));
module.exports = { collectActivity };
