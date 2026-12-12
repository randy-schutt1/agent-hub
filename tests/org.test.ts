import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listOrgWork, ACTIVE_MS } from '@/lib/server/org';
import { byPerson, shortModel, span, statusOf, visitorsBySession, type OrgWork } from '@/lib/org';

// A fake ~/.claude/projects: one session that ran /sahil and dispatched three roles.
const NOW = Date.parse('2026-12-11T20:00:00Z');
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'org-'));
  const proj = path.join(root, '-Users-me-projects-apps-x');
  const sid = 'sess-1', sub = path.join(proj, sid, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const line = (o: unknown) => JSON.stringify(o) + '\n';
  fs.writeFileSync(path.join(proj, sid + '.jsonl'),
    line({ type: 'user', cwd: '/Users/me/projects/apps/x', timestamp: '2026-12-11T19:00:00Z', message: { role: 'user', content: 'build it' } }) +
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'sahil' } }] } }));
  const dispatch = (id: string, meta: object, reply: string | null, mtime: number) => {
    fs.writeFileSync(path.join(sub, `agent-${id}.meta.json`), JSON.stringify(meta));
    const t = path.join(sub, `agent-${id}.jsonl`);
    fs.writeFileSync(t, line({ type: 'user', cwd: '/Users/me/projects/apps/x', timestamp: '2026-12-11T19:30:00Z', message: { role: 'user', content: 'Project: /Users/me/somewhere/zz-unknown-app. Fix it.' } }) +
      (reply ? line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: reply }] } }) : ''));
    fs.utimesSync(t, mtime / 1000, mtime / 1000);
  };
  dispatch('a1', { agentType: 'debugger', description: 'Find the crash', model: 'claude-opus-5-5' }, null, NOW - 60e3);
  dispatch('a2', { agentType: 'qa-tester', description: 'Mizan QA round 3', model: 'claude-opus-5-5', finished: true }, '**Verdict: FAIL.** Four tests weakened.', NOW - 3600e3);
  dispatch('a3', { agentType: 'web-builder', description: 'Slice S2', model: 'claude-sonnet-5-5' }, null, NOW - ACTIVE_MS - 60e3);
  dispatch('a4', { agentType: 'general-purpose', description: 'not org' }, null, NOW);
  dispatch('a5', { agentType: 'ios-builder', description: 'old', finished: true }, null, NOW - 100 * 3600e3);
  fs.utimesSync(path.join(proj, sid + '.jsonl'), (NOW - 30e3) / 1000, (NOW - 30e3) / 1000);
  return root;
}

describe('org work from Claude Code logs', () => {
  it('reads org dispatches with state, project, result and who sent them', async () => {
    const work = await listOrgWork({ root: fixture(), now: NOW, windowH: 72 });
    const by = Object.fromEntries(work.map(w => [w.person, w]));
    expect(Object.keys(by).sort()).toEqual(['debugger', 'qa-tester', 'sahil', 'web-builder']); // no general-purpose, nothing older than 72 h
    expect(by.debugger).toMatchObject({ state: 'working', task: 'Find the crash', model: 'claude-opus-5-5', sentBy: 'Sahil', agentId: 'cc:sess-1', project: 'zz-unknown-app' });
    expect(by['qa-tester']).toMatchObject({ state: 'done', result: 'FAIL' });
    expect(by['web-builder'].state).toBe('stopped'); // no finish, quiet past the active window
    expect(by.sahil).toMatchObject({ state: 'working', sentBy: 'You', startedAt: '2026-12-11T19:00:00Z' });
  });
  it('groups work per person and visitors per sending session', async () => {
    const work = await listOrgWork({ root: fixture(), now: NOW, windowH: 72 });
    const m = byPerson(work);
    expect(m.get('debugger')!.active).toHaveLength(1);
    expect(m.get('qa-tester')!.recent).toHaveLength(1);
    const v = visitorsBySession(work);
    expect([...v.keys()]).toEqual(['cc:sess-1']);
    expect(v.get('cc:sess-1')!.map((w: OrgWork) => w.person)).toEqual(['debugger']); // Sahil is a skill: no visitor
  });
  it('formats', () => {
    expect(shortModel('claude-sonnet-5-5')).toBe('sonnet 5.5');
    expect(shortModel('gpt-6')).toBe('gpt-6');
    expect(span(42)).toBe('42 s'); expect(span(600)).toBe('10 min'); expect(span(7200)).toBe('2 h');
    expect(statusOf('STATUS: done — 3 files written. Next.')).toBe('done — 3 files written');
    expect(statusOf('no status here')).toBeNull();
  });
});
