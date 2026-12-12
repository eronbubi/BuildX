'use strict';
// UserPromptSubmit: Claude Code lists the command as /buildx:BuildX and can pass a typed /BuildX on
// as plain text. This hook recognises the short form and adds the report. Fails open.
const path = require('path');
const { execFileSync } = require('child_process');

try {
  const input = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  const match = String(input.prompt || '').match(/^\s*\/buildx(?:\s+([\s\S]*))?$/i);
  if (match) {
    const script = path.join(__dirname, '..', 'scripts', 'buildx.js');
    const report = execFileSync(process.execPath, [script, '--card', '--session', input.session_id || '', (match[1] || '').trim()], { encoding: 'utf8' });
    const additionalContext = `The user ran the BuildX command. Follow these instructions exactly. Do not call any other tool, and do not calculate or add numbers.\n\n${report}`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }));
  }
} catch (_) {}
