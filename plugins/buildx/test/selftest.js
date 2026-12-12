#!/usr/bin/env node
// Runs BuildX against a made-up transcript with known totals. Usage: node test/selftest.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'buildx.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'buildx-test-'));
const project = path.join(home, 'projects', 'demo');
const ID = '00000000-0000-4000-8000-000000000001';
const FORK = '00000000-0000-4000-8000-000000000002';
const T0 = Date.parse('2026-12-01T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();

const human = (s, text) => ({ type: 'user', timestamp: at(s), promptId: 'p' + s, origin: { kind: 'human' }, message: { role: 'user', content: text } });
const command = (s, name, args) => human(s, `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`);
const result = (s) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } });
const usage = (o = {}) => ({
  input_tokens: o.input || 0, output_tokens: o.output || 0, cache_read_input_tokens: o.read || 0,
  cache_creation_input_tokens: (o.w5 || 0) + (o.w1 || 0),
  cache_creation: { ephemeral_5m_input_tokens: o.w5 || 0, ephemeral_1h_input_tokens: o.w1 || 0 },
  server_tool_use: { web_search_requests: o.search || 0 }, speed: o.speed || 'standard', inference_geo: o.geo || 'global',
  iterations: o.iterations,
});
const reply = (s, id, model, o) => ({ type: 'assistant', timestamp: at(s), message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: usage(o) } });
const write = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n{"type":"assistant","half');
};
const run = (id, ...args) => execFileSync('node', [SCRIPT, '--session', id, ...args], {
  encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_SESSION_ID: '' },
});
const has = (text, part) => assert.ok(text.includes(part), `missing "${part}" in:\n${text}`);

const M = 1e6;
const first = [
  human(0, 'first task'),
  // The same response on two lines counts once, with the final numbers: $20 + $4 + $5 + $8 + $0.20 = $37.20
  reply(10, 'a', 'claude-opus-5-5', { output: 5 }),
  reply(20, 'a', 'claude-opus-5-5', { output: M, input: M, w5: M, w1: M, read: M }),
  result(60),
  // Reopened a day later: the placeholder reply is no work.
  { type: 'assistant', timestamp: at(90000), message: { id: 's', model: '<synthetic>', usage: usage() } },
];
const second = [
  human(100000, 'second | task'),
  // Fast mode doubles the price: $40
  reply(100030, 'b', 'claude-opus-5-5', { output: M, speed: 'fast' }),
  // Haiku 5.5 above 100K prompt tokens: 1M input = $0.50. Below: 100K input = $0.01
  reply(100040, 'c', 'claude-haiku-5-5', { input: M }),
  reply(100050, 'd', 'claude-haiku-5-5-20260901', { input: 100000 }),
  // Two searches: $0.02
  reply(100060, 'e', 'claude-opus-5-5', { search: 2 }),
  command(100100, 'buildx:BuildX', ''),
  reply(100110, 'x', 'claude-opus-5-5', { output: M }),
  human(100200, '/BuildX session'),
  reply(100210, 'y', 'claude-opus-5-5', { output: M }),
];
write(path.join(project, ID + '.jsonl'), [{ type: 'custom-title', customTitle: 'Old' }, ...first, ...second, { type: 'custom-title', customTitle: 'My | Title' }]);
// A parallel subagent that runs 30 s longer than the main conversation: $10 * 1.1 (US only) = $11
write(path.join(project, ID, 'subagents', 'agent-1.jsonl'), [
  { ...human(100035, 'sub task'), isSidechain: true },
  reply(100090, 'sub', 'claude-sonnet-5-5', { output: M, geo: 'us' }),
]);
write(path.join(home, 'projects', 'other', FORK + '.jsonl'), [
  { type: 'derived-from', sessions: [{ id: ID, via: 'fork' }] },
  // Some Claude Code versions set the counts of copied responses to 0.
  ...first.map((r) => (r.type === 'assistant' ? { ...r, message: { ...r.message, usage: usage() } } : r)),
  human(200000, 'fork task'),
  // Two attempts in one response: $20 on Opus 5.5 plus $40 on the Fable 5.2 advisor
  reply(200010, 'f', 'claude-opus-5-5', { output: M, iterations: [
    { type: 'message', ...usage({ output: M }) },
    { type: 'advisor_message', model: 'claude-fable-5-2', ...usage({ output: M }) },
  ] }),
  reply(200020, 'g', 'claude-future-9', { output: 7 }),
]);

try {
  const last = run(ID);
  has(last, 'second task');
  has(last, '**API-Kosten:** $51.53'); // 40 + 0.50 + 0.01 + 0.02 + 11, without the BuildX turn
  has(last, '**Arbeitszeit:** 1 min 30 s');
  has(last, 'Davon Subagents: $11.00');
  has(last, 'Websuche (2×) | | $0.020');
  assert.strictEqual(run(ID, 'last'), last);

  const session = run(ID, 'session');
  has(session, '**API-Kosten:** $128.73'); // 37.20 + 51.53 + 2 * 20 for the BuildX turns themselves
  has(session, '**Arbeitszeit:** 2 min 50 s'); // 60 s + 90 s + 2 * 10 s, not the idle day in between
  assert.strictEqual(run(ID, 'ganze session'), session);

  const fork = run(FORK, 'session');
  has(fork, '$97.20 (unvollständig)');
  has(fork, 'claude-future-9 (7 Tokens, kein Preis bekannt)');
  has(fork, 'Diese Session ist ein Fork: $37.20');

  // The copied first task counts once, for the original session: 128.73 + 60
  const all = run(FORK, 'all');
  has(all, 'alle 2 Sessions');
  has(all, '**API-Kosten:** $188.73 (unvollständig)');
  has(all, '**Arbeitszeit:** 3 min 10 s'); // 2 min 50 s + 20 s
  has(all, '| 1 | My Title | 1.12.2026 | $128.73 |');
  has(all, '| 2 | first task **(diese)** | 3.12.2026 | $60.00 | 2.0 Mio | 20 s |');
  assert.strictEqual(run(FORK, 'alle sessions und rangliste'), all);
  const top = run(FORK, 'all 1');
  has(top, 'Top 1 von 2');
  has(top, '| | Übrige 1 Sessions | | $60.00 |');
  has(top, 'Diese Session liegt auf Platz 2.');

  const hook = (prompt) => execFileSync('node', [path.join(__dirname, '..', 'hooks', 'short-command.js')], {
    encoding: 'utf8', input: JSON.stringify({ prompt, session_id: ID }), env: { ...process.env, CLAUDE_CONFIG_DIR: home },
  });
  has(JSON.parse(hook('/BuildX session')).hookSpecificOutput.additionalContext, session.trim());
  has(JSON.parse(hook('/buildx')).hookSpecificOutput.additionalContext, last.trim());
  assert.strictEqual(hook('/buildx:BuildX session'), '');
  assert.strictEqual(hook('Was macht /BuildX?'), '');

  const cardOut = run(ID, '--card', 'all');
  has(cardOut, 'mcp__visualize__show_widget');
  has(cardOut, '$188.73');
  has(cardOut, 'BuildX Plugin by Convergent');
  has(cardOut, '["1. My Title (diese)",100,"$128.73","#f2a600","2 min 50 s"]');
  has(cardOut, '<text>\n' + run(ID, 'all').trim() + '\n</text>');
  assert.ok(!run(ID, '--card', '5h').includes('<card>'));

  for (const wrong of ['5h', 'session 5', 'all 5 6', 'all foo']) has(run(ID, wrong), 'Erlaubt:');
  has(run('00000000-0000-4000-8000-00000000000f'), 'noch kein Transcript');
  console.log('BuildX selftest: all checks passed');
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
