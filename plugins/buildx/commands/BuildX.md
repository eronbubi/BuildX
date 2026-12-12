---
description: BuildX - API cost, tokens and duration since your last prompt, for the whole session, or for all sessions with a ranking
argument-hint: "[last | session | all [rows]]"
allowed-tools: Bash(node:*)
disable-model-invocation: true
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/buildx.js" --session "${CLAUDE_SESSION_ID}" "$ARGUMENTS"`

The text above is the finished BuildX report. Print it to the user unchanged and in full, as normal markdown and not in a code block. Do not call any tool, do not calculate or add numbers, and write nothing before or after it.
