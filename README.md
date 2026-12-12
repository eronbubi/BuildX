<p align="center">
  <img src="assets/banner.svg" alt="BuildX: what did that prompt cost?" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-e8794a?style=for-the-badge" alt="Claude Code plugin">
  <img src="https://img.shields.io/badge/dependencies-none-16181d?style=for-the-badge" alt="No dependencies">
  <img src="https://img.shields.io/badge/API%20key-not%20needed-16181d?style=for-the-badge" alt="No API key needed">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16181d?style=for-the-badge" alt="MIT license"></a>
</p>

<p align="center">
  <sub>BuildX Plugin by Convergent</sub><br>
  <b>One command shows how long Claude worked, how many tokens it used<br>and what that would have cost on the Claude API.</b>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#how-it-counts">How it counts</a> ·
  <a href="#accuracy">Accuracy</a> ·
  <a href="#prices">Prices</a>
</p>

---

## Install

You need [Claude Code](https://code.claude.com/docs) and Node.js.

```
claude plugin marketplace add eronbubi/BuildX
claude plugin install buildx@buildx-local
```

Then start a new session, or type `/reload-plugins` in an open one.

## Usage

| Command | Shows |
|---|---|
| `/BuildX` | Everything since your last prompt |
| `/BuildX session` | The whole session |
| `/BuildX all` | All sessions together, with the 20 most expensive ones ranked |
| `/BuildX all 100` | The same with 100 rows |
| `/BuildX heute`, `gestern`, `7d`, `3w`, `monat` | One period, with the cost per day and the 10 most expensive sessions |
| `/BuildX limits` | How often you hit your plan limits, and how often you would have on other plans |
| `/BuildX abo` | The subscription price used for the comparison |
| `/BuildX abo 100 2026-08-28` | Saves your own price per month and start date |

Claude Code lists the command as `/buildx:BuildX`. The short form works too, through a small hook.

In the Claude desktop app the report appears as a card in the chat, like the one in the banner. Where cards are not available, such as in the terminal, Claude prints it as text.

The report is in German. The text version with made-up numbers:

> **BuildX Plugin by Convergent: ganze Session**
>
> - **Arbeitszeit:** 12 min 4 s (14:02 bis 14:31, total 29 min 10 s)
> - **API-Kosten:** $3.10
> - **Tokens:** 4'652'500, davon 50'000 von Claude geschrieben
>
> | | Tokens | Kosten |
> |---|---:|---:|
> | Output (davon 15'000 Denken) | 50'000 | $1.00 |
> | Input neu | 2'500 | $0.010 |
> | Cache geschrieben | 150'000 | $1.20 |
> | Cache gelesen | 4'450'000 | $0.890 |

Periods and `all` also compare the API cost with your subscription and count your limit hits.

It also lists the cost per model, the share of subagents and the cost of web searches.

## How it counts

BuildX reads the transcripts that Claude Code keeps in `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`). It changes nothing there, apart from the price you save with `/BuildX abo`, and sends nothing to other services. The finished report goes into your chat, where Claude shows it.

- **Tokens:** one API response is stored as several lines, and its usage is counted once. Subagents and `/compact` are included.
- **Working time:** runs from a prompt to the last reply or tool result. Parallel subagents count once, and idle time between prompts is left out. Waiting for a permission prompt counts, because the transcript does not mark it.
- **Last prompt:** starts at the last prompt Claude worked on and leaves `/BuildX` itself out.
- **Forks:** `/BuildX session` includes the copied part and says how much it cost. `/BuildX all` counts it once, for the original session.
- **All sessions:** covers the transcripts still on your computer. About 3 GB take around 20 seconds.

## Subscription and limits

- **Subscription:** BuildX reads your plan from Claude Code's own settings and uses its list price (Pro $20, Max $100, Ultra $200). Claude Code stores no payments, so enter your own price with `/BuildX abo` if it differs. It is saved in `~/.claude/buildx.json`.
- **Limit hits** are counted, not estimated: Claude Code writes every refused request to the transcript. Several refusals in one window are one hit.
- **5-hour use in percent** is an estimate, because transcripts do not say how full a window was. BuildX takes the API value of windows that hit the limit, plus readings of `/usage`, as known points and compares every other window with the nearest ones. Anthropic can change limits at any time, and use outside Claude Code is not visible.
- **Other plans:** the same estimated use, measured against the 5-hour limit of that plan. [Max has five times the limit of Pro](https://claude.com/pricing). Ultra has no 5-hour limit for verified accounts. Weekly limits of other plans are not calculated.

## Accuracy

Claude Code makes some background calls that it does not write to the transcript, so BuildX cannot see them. Compared with Claude Code's own cost record for 28 sessions that ran without a restart (checked on 2026-12-12), BuildX showed 95 % of the cost overall, and 77 % to 100 % per session.

With a Claude subscription you do not pay these amounts. They show what the same tokens cost at API list prices.

## Prices

[`pricing.json`](plugins/buildx/scripts/pricing.json) holds [Anthropic's list prices](https://platform.claude.com/docs/en/about-claude/pricing), checked on 2026-12-12. It covers fast mode, US-only inference and the higher Haiku 5.5 price above 100,000 prompt tokens.

When a new model comes out, add it there. Until then the report marks the cost as incomplete.

## Test

```
node plugins/buildx/test/selftest.js
```

## License

[MIT](LICENSE). BuildX Plugin by Convergent is an independent project and not made by Anthropic.
