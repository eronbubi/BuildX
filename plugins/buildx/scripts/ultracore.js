#!/usr/bin/env node
// ultracore - every statistic of all sessions as one dashboard.
// Usage: node ultracore.js [--card] [--session <id>] [abo [price] [start]]
// Reads all transcripts. Writes ultracore.html and buildx.json into ~/.claude/buildx.
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const core = require('./buildx.js');
const limits = require('./limits.js');
const subscription = require('./subscription.js');
const { widget, widths, COLORS } = require('./widget.js');

const { num, usd, short, duration, day, startOfDay, summarize, workTime } = core;
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const WEEK = 7;

// Reads every session. A fork repeats calls of its original session; they count once, for the
// original, because sessions are read from oldest to newest.
async function collectAll() {
  const counted = new Set();
  const all = { sessions: [], calls: [], hits: [], readings: limits.cachedReading(core.CONFIG_HOME) };
  for (const { id, main, extra } of core.allSessions()) {
    const data = core.newData();
    for (const f of main) await core.readTranscript(f, data, true);
    for (const f of extra) await core.readTranscript(f, data, false);
    all.hits.push(...data.hits);
    all.readings.push(...data.readings);
    let copiedUntil = 0;
    const calls = [];
    for (const [key, c] of data.calls) {
      if (counted.has(key)) { copiedUntil = Math.max(copiedUntil, c.time); continue; }
      counted.add(key);
      c.cost = summarize([c]).cost;
      calls.push(c);
      all.calls.push(c);
    }
    if (!calls.length) continue;
    const s = summarize(calls);
    all.sessions.push({
      id,
      title: core.excerpt(data.title || (data.prompts.length ? data.prompts[0].text : ''), 60) || 'Ohne Titel',
      from: calls.reduce((a, c) => Math.min(a, c.time), Infinity),
      cost: s.cost,
      tokens: s.total,
      requests: s.requests,
      work: workTime(copiedUntil ? ownSpans(data.spans, calls, copiedUntil) : data.spans),
    });
  }
  all.calls.sort((a, b) => a.time - b.time);
  all.sessions.sort((a, b) => b.cost - a.cost);
  return all;
}

// The time a fork worked itself: only spans with a call of its own, from the last copied call on.
function ownSpans(spans, calls, copiedUntil) {
  return spans
    .filter((x) => calls.some((c) => c.time >= x.start && c.time <= x.end))
    .map((x) => ({ start: Math.max(x.start, copiedUntil), end: x.end }));
}

// The activity statistics read the same files again, so they run in a second thread.
function activityInThread() {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'activity.js'), { workerData: core.PROJECTS });
    worker.once('message', resolve);
    worker.once('error', reject);
  });
}

function weekly(calls) {
  const bins = [];
  for (let t = startOfDay(calls[0].time); t <= calls[calls.length - 1].time; t = startOfDay(t, WEEK)) bins.push({ start: t, cost: 0 });
  let i = 0;
  for (const c of calls) {
    while (i < bins.length - 1 && bins[i + 1].start <= c.time) i++;
    bins[i].cost += c.cost;
  }
  return bins;
}

// Days, hours, streaks and records, all from the API calls.
function timing(calls) {
  const days = new Map();
  const months = new Map();
  const hours = new Map();
  const heat = WEEKDAYS.map(() => Array(24).fill(0));
  let context = 0;
  let longest = { tokens: 0, time: 0 };
  let night = 0;
  for (const c of calls) {
    const d = new Date(c.time);
    const t = core.tokensOf(c.usage);
    const prompt = t.input + t.write5m + t.write1h + t.read;
    const key = startOfDay(c.time);
    const add = (map, k, v) => map.set(k, (map.get(k) || 0) + v);
    const entry = days.get(key) || { tokens: 0, cost: 0 };
    entry.tokens += prompt + t.output;
    entry.cost += c.cost;
    days.set(key, entry);
    add(months, `${d.getMonth() + 1}.${d.getFullYear()}`, c.cost);
    add(hours, new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()).getTime(), 1);
    heat[(d.getDay() + 6) % 7][d.getHours()]++;
    if (d.getHours() < 6) night++;
    context = Math.max(context, prompt);
    if (t.output > longest.tokens) longest = { tokens: t.output, time: c.time };
  }
  let streak = 0;
  let current = 0;
  let previous = 0;
  for (const key of [...days.keys()].sort((a, b) => a - b)) {
    current = previous && startOfDay(previous, 1) === key ? current + 1 : 1;
    streak = Math.max(streak, current);
    previous = key;
  }
  const best = (map, value = (v) => v) => [...map].sort((a, b) => value(b[1]) - value(a[1]))[0];
  const topDay = best(days, (v) => v.cost);
  const topHour = best(hours);
  const topMonth = best(months);
  return {
    heat,
    facts: [
      ['Aktive Tage', num(days.size)],
      ['Längste Serie', `${num(streak)} Tage am Stück`],
      ['Teuerster Tag', `${day(topDay[0])} (${usd(topDay[1].cost)}, ${short(topDay[1].tokens)} Tokens)`],
      ['Teuerster Monat', `${topMonth[0]} (${usd(topMonth[1])})`],
      ['Stressigste Stunde', `${day(topHour[0])}, ${new Date(topHour[0]).getHours()} Uhr (${num(topHour[1])} Anfragen)`],
      ['Anfragen pro aktivem Tag', num(calls.length / days.size)],
      ['Nachts (0 bis 6 Uhr)', `${((100 * night) / calls.length).toFixed(1)} % der Anfragen`],
      ['Grösster Kontext', `${num(context)} Tokens`],
      ['Längste Antwort', `${num(longest.tokens)} Tokens (${day(longest.time)})`],
    ],
  };
}

async function buildReport(currentId) {
  const activityPromise = activityInThread();
  const all = await collectAll();
  const activity = await activityPromise;
  if (!all.calls.length) return { text: 'BuildX: Es gibt noch keine Session mit API-Anfragen.' };

  const s = summarize(all.calls);
  const from = all.calls[0].time;
  const work = all.sessions.reduce((a, r) => a + r.work, 0);
  const plan = subscription.load(core.CONFIG_HOME);
  const paid = subscription.paid(plan, from, Date.now());
  const u = limits.analyze(all, () => true);
  if (u.full) subscription.save(core.CONFIG_HOME, { fullWindow: Math.round(u.full) }); // for /BuildX last and session
  const weeks = weekly(all.calls);
  const when = timing(all.calls);
  const parts = core.costParts(s);
  const title = `Ultracore: alle ${num(all.sessions.length)} Sessions seit ${day(from)}`;

  const kpis = [
    ['clock', COLORS.blue, 'Arbeitszeit', duration(work)],
    ['stack-2', COLORS.violet, 'Tokens', short(s.total)],
    ['send', COLORS.green, 'API-Anfragen', num(s.requests)],
    ...(paid ? [['trophy', COLORS.yellow, 'Abo-Wert', core.times(s.cost / paid)]] : []),
    ['ban', COLORS.pink, 'Limit-Treffer', `${num(u.hits5h + u.hitsWeek)}×`],
    ...(u.points ? [['gauge', COLORS.red, '5-h-Verbrauch', `~${num(u.percent)} %`]] : []),
  ];
  const plans = [
    { name: plan.title ? `${plan.title} (dein Plan)` : 'Dein Plan', hits: u.hits5h, kind: 'gezählt' },
    ...limits.otherPlans(u, plan.name).map((x) => ({ name: x.title, hits: x.hits, kind: x.noLimit ? 'kein Limit' : 'geschätzt' })),
  ];
  const count = (test) => u.windows.filter((w) => test(w.percent)).length;
  const ranges = [
    ...[[0, 25], [25, 50], [50, 75], [75, 100]].map(([lo, hi]) => [`${lo} bis ${hi} %`, count((p) => p >= lo && p < hi)]),
    ['Limit erreicht', count((p) => p >= 100)],
  ];
  const models = [...s.models].sort((a, b) => b[1].cost - a[1].cost);
  const messages = all.sessions.map((r) => [r.title, activity.messages[r.id] || 0]).sort((a, b) => b[1] - a[1]);

  const data = {
    title,
    total: usd(s.cost),
    kpis,
    parts,
    weeks: weeks.map((w) => [day(w.start), w.cost, usd(w.cost)]),
    heat: { days: WEEKDAYS, rows: when.heat },
    limits: u.points ? { plans: plans.map((p) => [p.name, p.hits, p.kind]), ranges } : null,
    ranking: all.sessions.map((r) => [r.title, day(r.from), duration(r.work), short(r.tokens), usd(r.cost), r.cost, r.id === currentId]),
    sections: [
      {
        title: 'Überblick',
        facts: [
          ['Sessions', num(all.sessions.length)], ['Subagents', num(activity.totals.subagents)], ['Kosten der Subagents', usd(s.agentCost)],
          ['Output von Claude', `${num(s.tokens.output)} Tokens`], ['davon Denken', `${num(s.tokens.thinking)} Tokens`],
          ['Neuer Input', `${num(s.tokens.input)} Tokens`], ['Cache geschrieben', `${num(s.tokens.write)} Tokens`], ['Cache gelesen', `${num(s.tokens.read)} Tokens`],
          ['Cache-Quote', core.cacheRate(s)], ['Web-Suchen über die API', num(s.searches)],
          ['Output pro Token von dir', activity.totals.userTokens ? `${num(s.tokens.output / activity.totals.userTokens)} Tokens` : ''],
          ['Transcripts auf der Festplatte', `${(activity.totals.sizeBytes / 1e9).toFixed(2)} GB`],
          ...(paid ? [['Abo', `${usd(paid)} bisher (${plan.label})`]] : []),
          ['5-Stunden-Limit erreicht', `${num(u.hits5h)}×`], ['Wochenlimit erreicht', `${num(u.hitsWeek)}×`],
        ],
        bars: [
          { title: 'Kosten pro Modell', items: models.map(([name, m]) => [name.replace('claude-', ''), m.cost, s.unknown.has(name) ? 'kein Preis' : usd(m.cost)]) },
          { title: 'Meiste Nachrichten', items: messages.slice(0, 6) },
        ],
      },
      { title: 'Wann', facts: when.facts, bars: [] },
      ...activity.sections,
    ],
    note: `Listenpreise von Anthropic, Stand ${core.PRICING.checked}. Es zählt, was als Transcript auf diesem Gerät liegt. Hintergrund-Aufrufe von Claude Code fehlen, real wären es meist ein paar Prozent mehr. `
      + (u.points ? `5-Stunden-Prozente und Treffer anderer Pläne sind geschätzt, aus ${num(u.points)} Messpunkten; Wochenlimits anderer Pläne sind nicht berechnet.` : ''),
  };

  const folder = path.join(core.CONFIG_HOME, 'buildx');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'ultracore.html');
  const template = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  fs.writeFileSync(file, template.replace('"__DATA__"', () => JSON.stringify(data).replace(/</g, '\\u003c')));

  const heights = widths(weeks.map((w) => w.cost));
  const top = all.sessions.slice(0, 5);
  const topWidths = widths(top.map((r) => r.cost));
  return {
    file,
    text: toText(data, file),
    cardHtml: widget({
      title,
      total: usd(s.cost),
      parts,
      tiles: kpis,
      chart: { title: 'Kosten pro Woche', bars: weeks.map((w, i) => [`ab ${day(w.start)}: ${usd(w.cost)}`, heights[i]]) },
      bars: { title: 'Teuerste Sessions', rows: top.map((r, i) => [`${i + 1}. ${r.title}`, topWidths[i], usd(r.cost)]) },
      facts: [],
      foot: 'Alle Statistiken stehen im Dashboard.',
    }),
  };
}

// The same statistics as markdown, for places without cards.
function toText(data, file) {
  const out = [`**${core.BRAND}: ${data.title}**`, '', `- **API-Kosten:** ${data.total}`, ...data.kpis.map(([, , label, value]) => `- **${label}:** ${value}`)];
  if (data.limits) out.push(`- **5-Stunden-Limit in den Plänen:** ${data.limits.plans.map(([name, hits, kind]) => `${name} ${num(hits)}× (${kind})`).join(', ')}`);
  out.push('', '| # | Session | Kosten | Arbeitszeit |', '|---:|---|---:|---:|', ...data.ranking.slice(0, 10).map((r, i) => `| ${i + 1} | ${r[0]} | ${r[4]} | ${r[2]} |`));
  for (const section of data.sections) {
    out.push('', `**${section.title}**`, '', ...section.facts.filter((x) => x[1]).map(([label, value]) => `- ${label}: ${value}`));
    for (const b of section.bars) if (b.items.length) out.push(`- ${b.title}: ${b.items.map(([label, n, shown]) => `${label} ${shown || num(n)}`).join(', ')}`);
  }
  out.push('', data.note, '', `Dashboard: ${file}`);
  return out.join('\n');
}

function withInstructions({ text, cardHtml, file }) {
  if (!cardHtml) return `Print only this text to the user, unchanged:\n\n${text}`;
  return [
    'This is a finished ultracore report. Show it like this, and write nothing yourself:',
    '1. Call the tool SendUserFile once, to open the dashboard with all statistics:',
    `   files: [${JSON.stringify(file)}], status: "normal", display: "render", caption: "Ultracore: alle Statistiken".`,
    '2. Call the tool mcp__visualize__show_widget once. If it is deferred, load it with ToolSearch first. The card already follows the design rules, so do not call read_me.',
    '   title: "ultracore_report", loading_messages: ["Alle Sessions werden gezählt"], widget_code: the content of the card element below, unchanged.',
    'Only if neither tool exists or works, print the content of the text element below unchanged, as normal markdown.',
    '',
    `<card>${cardHtml}</card>`,
    '',
    `<text>\n${text}\n</text>`,
  ].join('\n');
}

async function main() {
  const { session, asCard, words } = core.parseArgs(process.argv.slice(2));
  let result;
  if (words[0] === 'abo') result = { text: subscription.command(core.CONFIG_HOME, words.slice(1)) };
  else if (words.length) result = { text: 'BuildX: `/ultracore` zeigt alle Statistiken. Den Abo-Preis änderst du mit `/ultracore abo 100 2026-08-28`.' };
  else result = await buildReport(session || process.env.CLAUDE_CODE_SESSION_ID);
  console.log(asCard ? withInstructions(result) : result.text);
}

if (require.main === module) main().catch((e) => { console.log(`BuildX-Fehler: ${e.message}`); });
module.exports = { collectAll };
