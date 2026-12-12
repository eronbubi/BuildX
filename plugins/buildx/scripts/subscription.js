'use strict';
// Subscription plan and price. Claude Code stores which plan an account has, but no payments. The
// price is therefore the list price of that plan, unless the user saved one with `/ultracore abo`.
const fs = require('fs');
const os = require('os');
const path = require('path');

// US list prices per month, https://claude.com/pricing, checked 2026-12-12.
const PLANS = {
  pro: { title: 'Pro', price: 20 },
  max: { title: 'Max', price: 100 },
  ultra: { title: 'Ultra', price: 200 },
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

const savedFile = (home) => path.join(home, 'buildx', 'buildx.json');

function save(home, values) {
  fs.mkdirSync(path.dirname(savedFile(home)), { recursive: true });
  fs.writeFileSync(savedFile(home), JSON.stringify({ ...readJson(savedFile(home)), ...values }, null, 2) + '\n');
}

function planName(account) {
  const text = `${account.organizationRateLimitTier || ''} ${account.organizationType || ''}`.toLowerCase();
  if (/ultra|max_20x/.test(text)) return 'ultra';
  if (/max/.test(text)) return 'max';
  return /claude_pro/.test(text) ? 'pro' : '';
}

function load(home) {
  const accountFile = path.join(process.env.CLAUDE_CONFIG_DIR ? home : os.homedir(), '.claude.json');
  const account = readJson(accountFile).oauthAccount || {};
  const saved = readJson(savedFile(home));
  const name = planName(account);
  const plan = PLANS[name];
  const price = saved.price || (plan && plan.price) || 0;
  return {
    name,
    title: plan ? plan.title : '',
    price,
    fullWindow: saved.fullWindow || 0, // API value of a full 5-hour window, estimated by ultracore
    start: Date.parse(saved.start || account.subscriptionCreatedAt || '') || 0,
    label: `${plan ? `${plan.title}, ` : ''}$${price} pro Monat${saved.price ? '' : ' laut Preisliste'}`,
  };
}

// What the subscription cost so far: one payment per month since it started.
function paid(plan, from, to) {
  if (!plan.price) return 0;
  const first = new Date(plan.start || from);
  let payments = 0;
  while (new Date(first.getFullYear(), first.getMonth() + payments, first.getDate()).getTime() <= to) payments++;
  return plan.price * Math.max(1, payments);
}

// "/ultracore abo" shows the values, "/ultracore abo 100 2026-08-28" saves price and start date.
function command(home, words) {
  if (words.length) {
    const price = Number(words[0].replace(/^\$/, ''));
    const date = (words[1] || '').replace(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/, (_, d, m, y) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
    const dateOk = !date || (/^\d{4}-\d{2}-\d{2}$/.test(date) && Date.parse(date));
    if (!(price > 0) || !dateOk || words.length > 2) {
      return 'BuildX: So geht es: `/ultracore abo 100 2026-08-28` (Preis pro Monat in Dollar, Startdatum ist optional).';
    }
    save(home, { price, ...(date ? { start: date } : {}) });
  }
  const plan = load(home);
  if (!plan.price) return 'BuildX: Kein Abo gefunden. Trag den Preis so ein: `/ultracore abo 100 2026-08-28`.';
  const d = new Date(plan.start);
  const since = plan.start ? `, seit ${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}` : '';
  return `BuildX-Abo${words.length ? ' gespeichert' : ''}: ${plan.label}${since}.`;
}

module.exports = { load, save, paid, command };
