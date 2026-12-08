import { statcheck } from './statcheck.js';
import { grim } from './grim.js';
import { nConsistency, percentSum, ciPConflict, fTIdentity } from './consistency.js';
import { duplicateReferences } from './citations.js';

/**
 * The deterministic rule set.
 *
 * Every entry is a pure function of the paper record, runs without a model,
 * and is cheap enough to execute on every submission. Rules are ordered from
 * highest to lowest yield: the p-value recomputation catches the most.
 */
export const defaultChecks = [
  statcheck,
  grim,
  nConsistency,
  percentSum,
  fTIdentity,
  ciPConflict,
  duplicateReferences,
];
