import { CapsuleGeometry, Mesh, MeshStandardMaterial } from '@iwsdk/core';

/** A grab bar under the control panel: pinch / squeeze it (or ray-grab) to move the panel. */
export function createPanelHandle(): Mesh {
  const m = new Mesh(
    new CapsuleGeometry(0.014, 0.16, 6, 12),
    new MeshStandardMaterial({ color: '#f5d90a', roughness: 0.4, emissive: '#3a3000' }),
  );
  m.rotation.z = Math.PI / 2;
  m.name = 'panel-handle-bar';
  return m;
}
