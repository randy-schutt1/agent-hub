import type { PromptCtx } from './types';

/** The shape every team routine's prompt shares: who you are, the standing brief, this run's inputs, the answer contract. */
export function teamPrompt(c: PromptCtx, o: { rules: string[]; answer: string }) {
  return `You are ${c.agentName}. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}). Your standing brief is below; it is loaded fresh for every run and is the source of truth.

<standing-brief>
${c.brief.trim()}
</standing-brief>

## This run
- Today (America/New_York): ${c.today}.
- Read-only inputs, in ${c.contextDir}:
${c.files.map(f => `  - ${f.name}: ${f.about}`).join('\n')}
${o.rules.map(r => `- ${r}`).join('\n')}

## Your answer
${o.answer}`;
}
