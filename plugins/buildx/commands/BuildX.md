---
description: BuildX - API cost, tokens, working time and more since your last prompt or for the whole session
argument-hint: "[last | session]"
allowed-tools: Bash(node:*)
disable-model-invocation: true
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/buildx.js" --card --session "${CLAUDE_SESSION_ID}" "$ARGUMENTS"`

Follow the instructions above exactly. Do not call any other tool, and do not calculate or add numbers.
