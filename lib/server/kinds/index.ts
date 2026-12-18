import 'server-only';
import type { Routine, RoutineKindName } from '../routine-store';
import type { Kind } from './types';
import { leadsKind } from './jobpilot-leads';
import { curateKind } from './jobpilot-curate';
import { lettersKind } from './cover-letters';
import { applyKind } from './jobpilot-apply';
import { outreachKind } from './outreach-drafts';
import { followupKind } from './application-followup';
import { planKind } from './orchestrator-plan';
import { scoutKind } from './dawah-scout';
import { researchKind } from './dawah-research';
import { leadKind } from './dawah-lead';
import { strategyKind } from './dawah-strategy';
import { scriptKind } from './dawah-script';
import { strategyLeadKind } from './dawah-strategy-lead';
import { validateKind } from './dawah-validate';
import { creoleKind } from './dawah-creole';
import { peerKind } from './dawah-peer';
import { validationLeadKind } from './dawah-validation-lead';
import { directorKind } from './dawah-director';

// Every routine kind Agent Hub can run. A routine's `kind` picks its handler here.
const KIND: Record<RoutineKindName, Kind<never>> = {
  'jobpilot-leads': leadsKind as Kind<never>,
  'jobpilot-curate': curateKind as Kind<never>,
  'cover-letters': lettersKind as Kind<never>,
  'jobpilot-apply': applyKind as Kind<never>,
  'outreach-drafts': outreachKind as Kind<never>,
  'application-followup': followupKind as Kind<never>,
  'orchestrator-plan': planKind as Kind<never>,
  'dawah-scout': scoutKind as Kind<never>,
  'dawah-research': researchKind as Kind<never>,
  'dawah-research-lead': leadKind as Kind<never>,
  'dawah-strategy': strategyKind as Kind<never>,
  'dawah-script': scriptKind as Kind<never>,
  'dawah-strategy-lead': strategyLeadKind as Kind<never>,
  'dawah-validate': validateKind as Kind<never>,
  'dawah-creole': creoleKind as Kind<never>,
  'dawah-peer-review': peerKind as Kind<never>,
  'dawah-validation-lead': validationLeadKind as Kind<never>,
  'dawah-director': directorKind as Kind<never>,
};

export function kindOf<R extends Routine>(rt: R): Kind<R> {
  const k = KIND[rt.kind];
  if (!k) throw new Error(`Agent Hub can’t run routines of kind “${rt.kind}” yet.`);
  return k as unknown as Kind<R>;
}
export const knownKind = (k: unknown): k is RoutineKindName => typeof k === 'string' && k in KIND;
