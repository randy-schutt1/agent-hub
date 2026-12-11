#!/usr/bin/env node
// Stand-in for scripts/scout-transcribe.sh: <url> <dir> → <dir>/transcript.json from FAKE_YT_FIXTURES.transcripts[url]
// (or exits 1 with a message when there is none).
import fs from 'node:fs';
const [url, dir] = process.argv.slice(2);
const fx = JSON.parse(fs.readFileSync(process.env.FAKE_YT_FIXTURES, 'utf8'));
const segs = fx.transcripts?.[url];
setTimeout(() => {
  if (!segs) { console.error('[scout] no audio after download'); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${dir}/transcript.json`, JSON.stringify({ model: 'fake', device: 'cpu', seconds: 0.1, segments: segs }));
  console.log('[scout] done');
}, 50);
