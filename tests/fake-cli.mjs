#!/usr/bin/env node
// Stand-in for the claude CLI in tests. Behaviour comes from FAKE_MODE:
//   ok (default)    – waits 10–200 ms, prints Claude-style JSON echoing the prompt and session, with
//                     modelUsage naming the --model it was given (or FAKE_RAN_MODEL: a different model ran)
//   fail            – prints garbage and exits 1
//   model-rejected  – Claude-style error result for the requested model
//   network-once    – the first call (no FAKE_ONCE_FILE yet) fails with an API connection error, later calls work
// FAKE_ANSWER_FILE, when set, is the result text. FAKE_ANSWER_DIR, when set, picks <dir>/<Name>.md for a prompt
// that starts "You are <Name>" (or <dir>/message.md for "Message from <Lead> …").
// FAKE_ARGS_FILE, when set, receives the argv as JSON.
import fs from 'node:fs';
const args = process.argv.slice(2);
if (process.env.FAKE_ARGS_FILE) fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(args));
const prompt = args[args.indexOf('-p') + 1] ?? '';
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'claude-cli-default';
const mode = process.env.FAKE_MODE || 'ok';
if (mode === 'fail') { process.stdout.write('not json at all'); process.exit(1); }
if (mode === 'network-once' && !fs.existsSync(process.env.FAKE_ONCE_FILE)) {
  // like a Mac just woken: the first call can't reach the API; later calls work
  fs.writeFileSync(process.env.FAKE_ONCE_FILE, 'x');
  process.stdout.write(JSON.stringify({ is_error: true, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", session_id: resume || 'x' }) + '\n');
  process.exit(1);
}
if (mode === 'model-rejected') {
  // like the real CLI (2026-12-10): the error result still reports usage by its helper model
  process.stdout.write(JSON.stringify({ is_error: true, result: `There's an issue with the selected model (${model}). It may not exist or you may not have access to it.`, session_id: resume || 'x', modelUsage: { 'claude-haiku-5-5': { outputTokens: 12 } } }) + '\n');
  process.exit(1);
}
const ran = process.env.FAKE_RAN_MODEL || model;
function answerText() {
  const dir = process.env.FAKE_ANSWER_DIR;
  if (dir) {
    const who = /^You are (\w+)/.exec(prompt)?.[1] ?? (/^Message from /.test(prompt) ? 'message' : null);
    const f = who && `${dir}/${who}.md`;
    if (f && fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  }
  return process.env.FAKE_ANSWER_FILE ? fs.readFileSync(process.env.FAKE_ANSWER_FILE, 'utf8') : `ok:${prompt}`;
}
setTimeout(() => {
  process.stdout.write(JSON.stringify({ is_error: false, result: answerText(), session_id: resume || `new-${prompt}`,
    modelUsage: { [ran]: { outputTokens: 120 }, 'claude-haiku-helper': { outputTokens: 3 } } }) + '\n');
}, 10 + Math.floor(Math.random() * 190));
