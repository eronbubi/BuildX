---
description: BuildX - API cost, tokens and working time per prompt, session, period or overall, plus subscription value and limits
argument-hint: "[last | session | heute | 7d | monat | all [rows] | limits | abo]"
allowed-tools: Bash(node:*)
disable-model-invocation: true
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/buildx.js" --card --session "${CLAUDE_SESSION_ID}" "$ARGUMENTS"`

Follow the instructions above exactly. Do not call any other tool, and do not calculate or add numbers.
