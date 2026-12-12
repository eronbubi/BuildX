#!/usr/bin/env node
// ultracore - every statistic of all sessions as one card.
// Usage: node ultracore.js [--card] [--session <id>] [abo [price] [start]]
// Reads all transcripts. Writes only buildx.json into ~/.claude/buildx.
'use strict';
const path = require('path');
const { Worker } = require('worker_threads');
const core = require('./buildx.js');
const limits = require('./limits.js');
const subscription = require('./subscription.js');
const { widget, widths, COLORS } = require('./widget.js');

const { num, usd, short, duration, day, startOfDay, summarize, workTime } = core;
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const WEEK = 7;
const RANKING_ROWS = 20;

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
  const sortedBy = (map, value = (v) => v) => [...map].sort((a, b) => value(b[1]) - value(a[1]));
  const best = (map, value) => sortedBy(map, value)[0];
  const topDay = best(days, (v) => v.cost);
  const topHour = best(hours);
  const topMonth = best(months);
  const heatMax = Math.max(...heat.flat());
  const perHour = Array.from({ length: 24 }, (_, h) => [`${h} Uhr`, heat.reduce((a, row) => a + row[h], 0)]);
  const byCount = (list) => list.filter((x) => x[1]).sort((a, b) => b[1] - a[1]);
  return {
    heat: heat.map((row) => row.map((n) => (n ? Math.max(1, Math.round(9 * Math.sqrt(n / heatMax))) : 0)).join('')),
    lists: [
      ['Stärkste Tage (Tokens)', sortedBy(days, (v) => v.tokens).slice(0, 5).map(([k, v]) => [day(k), v.tokens, short(v.tokens)])],
      ['Anfragen pro Wochentag', byCount(heat.map((row, d) => [WEEKDAYS[d], row.reduce((a, b) => a + b, 0)]))],
      ['Stärkste Stunden (Anfragen)', byCount(perHour).slice(0, 7)],
    ],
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

  const cents = (n) => Math.round(n * 100) / 100;
  const modelName = (name) => name.replace('claude-', '');
  const nonEmpty = (lists) => lists.filter((x) => x[1].length);
  const ranked = all.sessions.slice(0, RANKING_ROWS);
  const rest = all.sessions.slice(RANKING_ROWS);
  const place = all.sessions.findIndex((r) => r.id === currentId);
  // [title, icon, facts, lists, heat]
  const sections = [
    ['Überblick', 'chart-donut', [
      ['Sessions', num(all.sessions.length)], ['Subagents', num(activity.totals.subagents)], ['Kosten der Subagents', usd(s.agentCost)],
      ['Output von Claude', `${num(s.tokens.output)} Tokens`], ['davon Denken', `${num(s.tokens.thinking)} Tokens`], ['Output der Subagents', `${num(s.agentOutput)} Tokens`],
      ['Neuer Input', `${num(s.tokens.input)} Tokens`], ['Cache geschrieben', `${num(s.tokens.write)} Tokens`], ['Cache gelesen', `${num(s.tokens.read)} Tokens`],
      ['Cache-Quote', core.cacheRate(s)],
      ['Output pro Token von dir', activity.totals.userTokens ? `${num(s.tokens.output / activity.totals.userTokens)} Tokens` : ''],
      ['Transcripts auf der Platte', `${(activity.totals.sizeBytes / 1e9).toFixed(2)} GB`],
      ...(paid ? [['Abo bisher', `${usd(paid)} (${plan.label})`]] : []),
    ], [
      ['Kosten pro Modell', models.map(([name, m]) => [modelName(name), cents(m.cost), s.unknown.has(name) ? 'kein Preis' : usd(m.cost)])],
      ['Tokens pro Modell', [...models].sort((a, b) => b[1].tokens - a[1].tokens).map(([name, m]) => [modelName(name), m.tokens, `${short(m.tokens)}, ${num(m.requests)} Anfragen`])],
    ]],
    ['Limits', 'gauge', [
      ['5-Stunden-Limit erreicht', `${num(u.hits5h)}×`], ['Wochenlimit erreicht', `${num(u.hitsWeek)}×`],
      ...(u.points ? [['5-Stunden-Verbrauch', `rund ${num(u.percent)} %`], ['5-Stunden-Fenster', num(u.windows.length)], ['Schnitt pro Fenster', `${num(u.percent / u.windows.length)} %`]] : []),
    ], u.points ? [
      ['5-Stunden-Limit erreicht, nach Plan', plans.map((p) => [p.name, p.hits, `${num(p.hits)}× (${p.kind})`])],
      ['So voll waren die Fenster', ranges],
    ] : []],
    ['Sessions', 'trophy', [
      ['Meiste Nachrichten', messages.length ? `${messages[0][0]} (${num(messages[0][1])})` : ''],
      ['Nachrichten pro Session', (activity.totals.userMessages / all.sessions.length).toFixed(1)],
      ['Diese Session', place < 0 ? '' : `Platz ${num(place + 1)} von ${num(all.sessions.length)}`],
      ...(rest.length ? [[`Übrige ${num(rest.length)} Sessions`, usd(rest.reduce((a, r) => a + r.cost, 0))]] : []),
    ], [
      ['Rangliste nach Kosten', ranked.slice(0, RANKING_ROWS / 2).map((r, i) => [`${i + 1}. ${r.title}`, cents(r.cost), `${usd(r.cost)}, ${duration(r.work)}`])],
      ['Rangliste, weitere Plätze', ranked.slice(RANKING_ROWS / 2).map((r, i) => [`${i + 1 + RANKING_ROWS / 2}. ${r.title}`, cents(r.cost), `${usd(r.cost)}, ${duration(r.work)}`])],
      ['Meiste Tokens', [...all.sessions].sort((a, b) => b.tokens - a.tokens).slice(0, 5).map((r) => [r.title, r.tokens, `${short(r.tokens)}, ${num(r.requests)} Anfragen`])],
      ['Meiste Nachrichten', messages.slice(0, 5)],
    ]],
    ['Wann', 'calendar', when.facts, when.lists, when.heat],
    ...activity.sections,
  ].map(([name, icon, facts, lists, heat]) => [name, icon, facts.filter((x) => x[1]), nonEmpty(lists), ...(heat ? [heat] : [])]);

  const note = `Listenpreise von Anthropic, Stand ${core.PRICING.checked}. Es zählt, was als Transcript auf diesem Gerät liegt. Hintergrund-Aufrufe von Claude Code fehlen, real wären es meist ein paar Prozent mehr.`
    + (u.points ? ` 5-Stunden-Prozente und Treffer anderer Pläne sind geschätzt, aus ${num(u.points)} Messpunkten.` : '');
  const heights = widths(weeks.map((w) => w.cost));
  return {
    text: toText({ title, total: usd(s.cost), kpis, sections, note }),
    cardHtml: widget({
      title,
      total: usd(s.cost),
      parts,
      tiles: kpis,
      chart: { title: 'Kosten pro Woche', bars: weeks.map((w, i) => [`ab ${day(w.start)}: ${usd(w.cost)}`, heights[i]]) },
      facts: [],
      sections,
      foot: note,
    }),
  };
}

// The same statistics as markdown, for places without cards.
function toText({ title, total, kpis, sections, note }) {
  const out = [`**${core.BRAND}: ${title}**`, '', `- **API-Kosten:** ${total}`, ...kpis.map(([, , label, value]) => `- **${label}:** ${value}`)];
  for (const [name, , facts, lists] of sections) {
    out.push('', `**${name}**`, '', ...facts.map(([label, value]) => `- ${label}: ${value}`));
    for (const [heading, items] of lists) out.push(`- ${heading}: ${items.map(([label, n, shown]) => `${label} ${shown || num(n)}`).join('; ')}`);
  }
  out.push('', note);
  return out.join('\n');
}

function withInstructions({ text, cardHtml }) {
  if (!cardHtml) return `Print only this text to the user, unchanged:\n\n${text}`;
  return [
    'This is a finished ultracore report, as a card and as text. Show it to the user as the card:',
    '1. Call the tool mcp__visualize__show_widget once. If it is deferred, load it with ToolSearch first. The card already follows the design rules, so do not call read_me.',
    '   title: "ultracore_report", loading_messages: ["Alle Sessions werden gezählt"], widget_code: the complete content of the card element below, unchanged. Leave nothing out, even though it is long.',
    '2. Write nothing else: no text before or after the card, and do not repeat the numbers.',
    'Only if that tool does not exist or fails, print the content of the text element below unchanged, as normal markdown.',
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
