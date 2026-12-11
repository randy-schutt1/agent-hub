#!/usr/bin/env node
// Stand-in for yt-dlp in tests. Fixtures come from FAKE_YT_FIXTURES (JSON): { meta: {url: {...}}, captions: {url: {lang: json3}} }.
//   -J <url>                                    → prints meta[url], or fails like an unsupported link
//   --write-subs|--write-auto-subs --sub-langs L -o <base> <url> → writes <base>.L.json3
import fs from 'node:fs';
const args = process.argv.slice(2);
const fx = JSON.parse(fs.readFileSync(process.env.FAKE_YT_FIXTURES, 'utf8'));
const url = args[args.length - 1];
if (args.includes('-J')) {
  const m = fx.meta[url];
  if (!m) { process.stderr.write(`ERROR: Unsupported URL: ${url}\n`); process.exit(1); }
  process.stdout.write(JSON.stringify(m)); process.exit(0);
}
if (args.includes('--write-subs') || args.includes('--write-auto-subs')) {
  const lang = args[args.indexOf('--sub-langs') + 1], base = args[args.indexOf('-o') + 1];
  const cap = fx.captions?.[url]?.[lang];
  if (cap) fs.writeFileSync(`${base}.${lang}.json3`, JSON.stringify(cap));
  process.exit(0);
}
process.exit(2);
