import { ImageOff } from 'lucide-react';
import { Button } from './ui/button';
import type { useImageResources } from '@/hooks/use-image-resources';

export function DocumentResourceNotice({ resources, t }: {
  resources: ReturnType<typeof useImageResources>;
  t: (key: string) => string;
}) {
  if (resources.count < 2) return null;
  return <output className="document-resource-notice" data-reader-tool>
    <ImageOff aria-hidden="true" />
    <span><strong>{t('文档中有图片未能加载')} ({resources.count})</strong>
      <small>{t(resources.restricted ? '外链图片未读取' : '请检查图片路径或网络连接。')}</small></span>
    <div><Button variant="ghost" onClick={resources.locate}>{t('定位图片')}</Button>
      {resources.count > resources.restricted && <Button variant="outline" onClick={resources.retry}>
        {t(resources.restricted ? '重试本地图片' : '重试所有未加载图片')}
      </Button>}</div>
  </output>;
}
