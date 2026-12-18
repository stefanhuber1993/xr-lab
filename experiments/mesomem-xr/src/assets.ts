import { AssetType, defineAssets } from '@iwsdk/core';

const publicAssetUrl = (filePath: string): string =>
  `${import.meta.env.BASE_URL}${filePath.replace(/^\/+/u, '')}`;

export default defineAssets({
  'control-panel': {
    url: publicAssetUrl('ui/control.uikitml'),
    type: AssetType.UIKitML,
    name: 'Control Panel',
  },
});
