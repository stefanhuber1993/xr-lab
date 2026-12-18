/**
 * Particle Life Garden. Placeholder until the real world lands; keep the export.
 */
import { PlaceholderWorld } from '../placeholder/placeholder.js';
import type { World } from '../world.js';

export function createWorld(): World {
  return new PlaceholderWorld('Particle Life Garden', 0.8, 'particle-life', { key: 'E', scale: 'dorian' });
}
