#!/usr/bin/env node
// Stand-in for `codex debug models`: an account catalog with two selectable models and one hidden one.
if (process.argv[2] === 'debug' && process.argv[3] === 'models') {
  process.stdout.write(JSON.stringify({ models: [
    { slug: 'gpt-listed-a', display_name: 'GPT Listed A', visibility: 'list' },
    { slug: 'gpt-hidden', display_name: 'GPT Hidden', visibility: 'hide' },
    { slug: 'gpt-listed-b', display_name: 'GPT Listed B', visibility: 'list' },
  ] }));
} else { process.stderr.write('unexpected args'); process.exit(2); }
