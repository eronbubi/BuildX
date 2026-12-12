---
description: BuildX - API cost, tokens and duration since your last prompt, for the whole session, or for all sessions with a ranking
argument-hint: "[last | session | all [rows]]"
allowed-tools: Bash(node:*)
disable-model-invocation: true
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/buildx.js" --card --session "${CLAUDE_SESSION_ID}" "$ARGUMENTS"`

Follow the instructions above exactly. Do not call any other tool, and do not calculate or add numbers.
