#!/usr/bin/env node
// Stand-in for the claude CLI in tests. Behaviour comes from FAKE_MODE:
//   ok (default) – waits 10–200 ms, prints Claude-style JSON echoing the prompt and session
//   fail         – prints garbage and exits 1
const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1] ?? '';
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
const mode = process.env.FAKE_MODE || 'ok';
if (mode === 'fail') { process.stdout.write('not json at all'); process.exit(1); }
setTimeout(() => {
  process.stdout.write(JSON.stringify({ is_error: false, result: `ok:${prompt}`, session_id: resume || `new-${prompt}` }) + '\n');
}, 10 + Math.floor(Math.random() * 190));
