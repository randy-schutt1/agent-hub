#!/usr/bin/env node
// Stand-in for `codex exec [resume <id>] --json -o <file> [-m <model>] … <prompt>` in tests.
// The event shapes match codex-cli 0.151 output captured on 2026-12-10. Behaviour comes from FAKE_MODE:
//   ok (default)    – answers "ok:<model>:<prompt>" and writes it to the -o file
//   model-rejected  – the API refuses the model: error + turn.failed events, no answer, exit 1
//   log-error       – an "ERROR: {…}" line on stderr only (no events, no answer), exit 1
//   no-answer       – the turn completes but there is no final message
//   quota           – the account is out of usage: error + turn.failed, exit 1
// FAKE_ANSWER_FILE, when set, is the final answer (instead of "ok:…").
// FAKE_ARGS_FILE, when set, receives the argv as JSON. A leading --search (top-level flag) is accepted.
import fs from 'node:fs';
const argv = process.argv.slice(2);
const args = argv[0] === '--search' ? argv.slice(1) : argv;
if (process.env.FAKE_ARGS_FILE) fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(argv));
const val = f => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const resume = args[1] === 'resume' ? args[args.length - 2] : null;
const prompt = args[args.length - 1];
const model = val('-m') || 'config-default';
const out = val('-o');
const mode = process.env.FAKE_MODE || 'ok';
const ev = e => process.stdout.write(JSON.stringify(e) + '\n');
const apiError = JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: `The '${model}' model is not supported when using Codex with a ChatGPT account.`, code: 'model_not_found', subreason: 'model_not_in_accessible_catalog' } });
const thread = resume || `01a2-new-${Math.random().toString(36).slice(2, 8)}`;

if (mode === 'log-error') {
  process.stderr.write(`OpenAI Codex v0.151.0\n--------\nmodel: ${model}\nsession id: ${thread}\n--------\n`);
  process.stderr.write(`warning: Model metadata for \`${model}\` not found. Defaulting to fallback metadata.\n`);
  process.stderr.write('2026-12-10T19:41:42.909399Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed\n');
  process.stderr.write(`ERROR: ${apiError}\n`);
  process.exit(1);
}
ev({ type: 'thread.started', thread_id: thread });
ev({ type: 'item.completed', item: { id: 'item_0', type: 'error', message: `Model metadata for \`${model}\` not found.` } });
ev({ type: 'turn.started' });
setTimeout(() => {
  if (mode === 'model-rejected') {
    ev({ type: 'error', message: apiError });
    ev({ type: 'turn.failed', error: { message: apiError } });
    process.exit(1);
  }
  if (mode === 'quota') {
    const m = "You've hit your usage limit. Upgrade to Pro or try again in 3 days.";
    ev({ type: 'error', message: m }); ev({ type: 'turn.failed', error: { message: m } });
    process.exit(1);
  }
  if (mode === 'no-answer') { if (out) fs.writeFileSync(out, ''); ev({ type: 'turn.completed', usage: {} }); return; }
  const text = process.env.FAKE_ANSWER_FILE ? fs.readFileSync(process.env.FAKE_ANSWER_FILE, 'utf8') : `ok:${model}:${prompt}`;
  ev({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text } });
  ev({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  if (out) fs.writeFileSync(out, text);
}, 10 + Math.floor(Math.random() * 90));
