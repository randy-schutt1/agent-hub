#!/usr/bin/env node
// Stand-in for scripts/scout-transcribe.sh: <url> <dir> → <dir>/transcript.json from FAKE_YT_FIXTURES.transcripts[url]
// (or exits 1 with a message when there is none).
// FAKE_YT_FIXTURES.slow[url] = N: like the real transcriber stopped for time, each run saves one more block of N to
// <dir>/transcript.json.partial.json and then hangs (Agent Hub stops it); the run that saves block N finishes.
import fs from 'node:fs';
const [url, dir] = process.argv.slice(2);
const fx = JSON.parse(fs.readFileSync(process.env.FAKE_YT_FIXTURES, 'utf8'));
const segs = fx.transcripts?.[url];
const marker = `${dir}/.failed-once`;
if ((fx.failOnce ?? []).includes(url) && !fs.existsSync(marker)) {
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(marker, 'x');
  console.error("ERROR: [youtube] x: Unable to download API page: Failed to resolve 'www.youtube.com' ([Errno 8] nodename nor servname provided, or not known)");
  process.exit(1);
}
const slow = fx.slow?.[url];
if (slow) {
  fs.mkdirSync(dir, { recursive: true });
  const pf = `${dir}/transcript.json.partial.json`;
  const done = (fs.existsSync(pf) ? JSON.parse(fs.readFileSync(pf, 'utf8')).done : 0) + 1;
  fs.writeFileSync(pf, JSON.stringify({ done, cuts: Array.from({ length: slow + 1 }, (_, i) => i * 16000 * 60) }));
  if (done < slow) setTimeout(() => {}, 600_000); // hangs until stopped
  else { fs.writeFileSync(`${dir}/transcript.json`, JSON.stringify({ model: 'fake', device: 'cpu', seconds: 1, segments: segs })); fs.rmSync(pf); }
} else setTimeout(() => {
  if (!segs) { console.error('[scout] no audio after download'); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${dir}/transcript.json`, JSON.stringify({ model: 'fake', device: 'cpu', seconds: 0.1, segments: segs }));
  console.log('[scout] done');
}, 50);
