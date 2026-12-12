import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// scripts/transcribe-kreyol.py saves after every block of audio and a rerun resumes after the last saved block
// (Workspace Principle 6: a long job checkpoints as it goes). The model is stubbed (AGENT_HUB_STT_FAKE=1); this
// runs the real script with creole-stt's Python (numpy) and ffmpeg, and is skipped on a Mac without them.

const PY = process.env.AGENT_HUB_STT_PYTHON || path.join(os.homedir(), 'projects/infrastructure/creole-stt/.venv/bin/python');
const SCRIPT = path.resolve(__dirname, '../scripts/transcribe-kreyol.py');
const has = (cmd: string, args: string[]) => { try { execFileSync(cmd, args, { stdio: 'ignore' }); return true; } catch { return false; } };
const ready = fs.existsSync(PY) && has('ffmpeg', ['-version']) && has(PY, ['-c', 'import numpy']);

let dir: string;
const env = { ...process.env, AGENT_HUB_STT_FAKE: '1', AGENT_HUB_STT_FAKE_SLEEP: '0.25', AGENT_HUB_STT_BLOCK_S: '10' };
const run = () => new Promise<number>(res => spawn(PY, [SCRIPT, path.join(dir, 'a.wav'), path.join(dir, 'transcript.json')], { env, stdio: 'ignore' }).on('exit', c => res(c ?? -1)));
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-stt-'));
  // 95 s: speech-like bursts with gaps, so the quiet-point search has something to find
  if (ready) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=95', '-af', "volume='if(lt(mod(t,4),3),1,0.01)':eval=frame", '-ar', '16000', path.join(dir, 'a.wav')]);
});
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }); });

describe.skipIf(!ready)('the Kreyòl transcriber', () => {
  it('saves after each block, and a rerun after a stop resumes there instead of starting over', async () => {
    const partial = path.join(dir, 'transcript.json.partial.json');
    const child = spawn(PY, [SCRIPT, path.join(dir, 'a.wav'), path.join(dir, 'transcript.json')], { env, stdio: 'ignore' });
    for (let i = 0; i < 100 && !fs.existsSync(partial); i++) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 400));
    child.kill('SIGTERM');
    await new Promise(r => child.on('exit', r));
    const stopped = JSON.parse(await fsp.readFile(partial, 'utf8'));
    const total = stopped.cuts.length - 1;
    expect(total).toBeGreaterThanOrEqual(8);
    expect(stopped.done).toBeGreaterThan(0);
    expect(stopped.done).toBeLessThan(total);
    expect(fs.existsSync(path.join(dir, 'transcript.json'))).toBe(false); // never half-written
    // cuts land near every 10 s, moved to a quiet moment
    for (let k = 1; k < total; k++) expect(Math.abs(stopped.cuts[k] - stopped.cuts[k - 1] - 160000)).toBeLessThanOrEqual(3 * 16000);

    expect(await run()).toBe(0);
    const out = JSON.parse(await fsp.readFile(path.join(dir, 'transcript.json'), 'utf8'));
    expect(fs.existsSync(partial)).toBe(false);
    expect(out.segments.length).toBe(total); // one per block, none twice
    const starts = out.segments.map((s: { start: number }) => s.start);
    expect(starts).toEqual(stopped.cuts.slice(0, -1).map((c: number) => Math.round(c / 16000 * 100) / 100));
    expect(out.segments[total - 1].end).toBeCloseTo(95, 0);
  });

  it('starts over when the partial file is for other audio', async () => {
    await fsp.writeFile(path.join(dir, 'transcript.json.partial.json'), JSON.stringify({ model: 'x', block_s: 10, samples: 1, cuts: [0, 1], done: 1, seconds: 0, segments: [{ start: 0, end: 1, text: 'stale' }] }));
    expect(await run()).toBe(0);
    const out = JSON.parse(await fsp.readFile(path.join(dir, 'transcript.json'), 'utf8'));
    expect(out.segments.some((s: { text: string }) => s.text === 'stale')).toBe(false);
  });
});

describe('cutting Whisper’s repetition loops', () => {
  it('keeps a phrase at most 3 times in a row, and leaves ordinary text alone', () => {
    const cut = (t: string) => execFileSync('python3', ['-c', `import importlib.util,sys
spec=importlib.util.spec_from_file_location('t', sys.argv[1]); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(m.collapse(sys.argv[2]))`, SCRIPT, t]).toString().trim();
    // seen live on 2026-12-12: a 2-minute clip came back with this phrase dozens of times
    expect(cut('Let me an fè bak. Let me an fè bak. Let me an fè bak. Let me an fè bak. Let me an fè bak. Let me tremble.')).toBe('Let me an fè bak. Let me an fè bak. Let me an fè bak. Let me tremble.');
    expect(cut('Amen amen amen amen amen. Bondye bon, Bondye bon!')).toBe('Amen amen amen Bondye bon, Bondye bon!');
    expect(cut('Jezi se Senyè. Jezi se Senyè. Jezi se Senyè.')).toBe('Jezi se Senyè. Jezi se Senyè. Jezi se Senyè.');
  });
});
