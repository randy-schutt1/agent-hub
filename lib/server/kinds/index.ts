import 'server-only';
import type { Routine, RoutineKindName } from '../routine-store';
import type { Kind } from './types';
import { leadsKind } from './jobpilot-leads';

// Every routine kind Agent Hub can run. A routine's `kind` picks its handler here.
const KIND: Partial<Record<RoutineKindName, Kind<never>>> = {
  'jobpilot-leads': leadsKind as Kind<never>,
};

export function kindOf<R extends Routine>(rt: R): Kind<R> {
  const k = KIND[rt.kind];
  if (!k) throw new Error(`Agent Hub can’t run routines of kind “${rt.kind}” yet.`);
  return k as unknown as Kind<R>;
}
export const knownKind = (k: unknown): k is RoutineKindName => typeof k === 'string' && k in KIND;
