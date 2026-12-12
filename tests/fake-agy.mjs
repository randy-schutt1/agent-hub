#!/usr/bin/env node
// Stand-in for the Antigravity CLI (agy) in tests: prints agy's --output-format json result.
// The answer is <FAKE_ANSWER_DIR>/<stage>.md, where the stage is read from the prompt ("stage: search" / "stage: excerpt").
// FAKE_ARGS_FILE, when set, receives the argv as JSON at <FAKE_ARGS_FILE>.<stage>.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
const args = process.argv.slice(2);
if (args[0] === 'models') { process.stdout.write('Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-high\tGemini 4 Carbon (High)\n'); process.exit(0); }
const prompt = args[args.indexOf('-p') + 1] ?? '';
const stage = /stage: (\w+)/.exec(prompt)?.[1] ?? 'none';
if (process.env.FAKE_ARGS_FILE) fs.writeFileSync(`${process.env.FAKE_ARGS_FILE}.${stage}`, JSON.stringify(args));
const conv = args.includes('--conversation') ? args[args.indexOf('--conversation') + 1] : randomUUID();
if (process.env.FAKE_AGY_FAIL_ONCE && stage === process.env.FAKE_AGY_FAIL_ONCE && !fs.existsSync(`${process.env.FAKE_ANSWER_DIR}/.failed-${stage}`)) {
  // like agy offline: the sign-in can't refresh, so it asks for a browser login and gives up
  fs.writeFileSync(`${process.env.FAKE_ANSWER_DIR}/.failed-${stage}`, 'x');
  process.stdout.write('Authentication required. Please visit the URL to log in:\nerror: authentication failed or timed out\n' + JSON.stringify({ conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out' }) + '\n');
  process.exit(1);
}
const f = `${process.env.FAKE_ANSWER_DIR}/${stage}.md`;
const response = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : `ok:${stage}`;
if (/run the shell command/.test(prompt)) { process.stdout.write(JSON.stringify({ conversation_id: conv, status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] }) + '\n'); process.exit(0); }
setTimeout(() => process.stdout.write(JSON.stringify({ conversation_id: conv, status: 'SUCCESS', response, duration_seconds: 1 }) + '\n'), 20);
