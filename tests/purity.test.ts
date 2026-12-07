import { describe, expect, it, vi } from 'vitest';

// Any module that reaches three.js, directly or through another, fails to load here.
vi.mock('three', () => {
  throw new Error('three.js loaded by a simulation module');
});

describe('simulation modules', () => {
  it('load without three.js, as a game server will (docs/specs/voie-des-stands.md §3.2, §5)', async () => {
    const modules = {
      pitLane: () => import('../src/world/pitLane'),
      devProbe: () => import('../src/world/devProbe'),
      sideCorridor: () => import('../src/world/sideCorridor'),
      barriers: () => import('../src/world/barriers'),
      road: () => import('../src/world/road'),
      rocks: () => import('../src/world/rocks'),
      kerbs: () => import('../src/world/kerbs'),
      tracksideData: () => import('../src/world/tracksideData'),
      lapTimer: () => import('../src/world/lapTimer'),
    };
    for (const [name, load] of Object.entries(modules)) await expect(load(), name).resolves.toBeDefined();
  });

  it('would notice one that does', async () => {
    await expect(import('../src/world/roadMesh')).rejects.toThrow();
  });
});
