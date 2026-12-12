---
description: BuildX ultracore - every statistic of all your sessions as a dashboard (cost, limits, ranking, tools, code, messages)
allowed-tools: Bash(node:*)
disable-model-invocation: true
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/ultracore.js" --card --session "${CLAUDE_SESSION_ID}" "$ARGUMENTS"`

Follow the instructions above exactly. Do not call any other tool, and do not calculate or add numbers.
