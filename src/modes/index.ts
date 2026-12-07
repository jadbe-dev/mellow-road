import { crawler } from './crawler';
import { drift } from './drift';
import { f1 } from './f1';
import { highway } from './highway';
import type { CompoundId } from '../vehicle/tyreWear';
import type { ModeConfig, ModeId } from './types';

export const MODES: Record<ModeId, ModeConfig> = { highway, f1, drift, crawler };
export const MODE_ORDER: ModeId[] = ['highway', 'f1', 'drift', 'crawler'];

/** The compound a car starts on: the player's choice when the car can run it, else the car's default. */
export function startCompound(mode: ModeConfig, wanted: CompoundId): CompoundId {
  return mode.compounds.includes(wanted) ? wanted : mode.compounds[0];
}
