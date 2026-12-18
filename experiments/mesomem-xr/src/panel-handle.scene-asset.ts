import { CapsuleGeometry, Mesh, MeshStandardMaterial } from '@iwsdk/core';

/**
 * A short horizontal grab bar below the control panel: pinch / squeeze it (or
 * ray-grab it) to move the panel. The rotation is baked into the geometry,
 * because a placed node's transform overrides the prototype's own.
 */
export function createPanelHandle(): Mesh {
  const g = new CapsuleGeometry(0.011, 0.07, 6, 12);
  g.rotateZ(Math.PI / 2);
  const m = new Mesh(g, new MeshStandardMaterial({ color: '#f5d90a', roughness: 0.4, emissive: '#3a3000' }));
  m.name = 'panel-handle-bar';
  return m;
}
