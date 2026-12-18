import { AssetType, defineAssets } from '@iwsdk/core';
import { createPanelHandle } from './panel-handle.scene-asset.js';

const publicAssetUrl = (filePath: string): string =>
  `${import.meta.env.BASE_URL}${filePath.replace(/^\/+/u, '')}`;

export default defineAssets({
  'panel-handle': createPanelHandle(),
  'control-panel': {
    url: publicAssetUrl('ui/control.uikitml'),
    type: AssetType.UIKitML,
    name: 'Control Panel',
  },
});
