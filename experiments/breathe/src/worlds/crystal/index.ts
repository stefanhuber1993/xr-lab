/**
 * Breathing Crystal. Placeholder until the real world lands; keep the export.
 */
import { PlaceholderWorld } from '../placeholder/placeholder.js';
import type { World } from '../world.js';

export function createWorld(): World {
  return new PlaceholderWorld('Breathing Crystal', 0.58, 'crystal', { key: 'D', scale: 'majorPentatonic' });
}
