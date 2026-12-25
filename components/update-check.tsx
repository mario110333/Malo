import { useState } from 'react';
import { Info } from 'lucide-react';
import { Button } from './ui/button';
import type { FileBridge } from '@/lib/native-files';

export function UpdateCheck({ bridge, active, t }: { bridge?: FileBridge; active: boolean; t: (text: string) => string }) {
  const [show, setShow] = useState(false);
  return <section tabIndex={-1} className="update-check" aria-label={t('软件更新')}>
    <div className="update-actions">
      <Button variant="outline" disabled={!bridge} aria-expanded={show} onClick={() => setShow(value => !value)}><Info />{t(bridge ? '如何更新' : '检查更新')}</Button>
    </div>
    <p className="setting-help">{t(bridge ? '预览版需要手动更新。' : '软件更新检查仅在 Windows 桌面版中可用。')}</p>
    <output className="update-result" aria-live="polite" aria-atomic="true">
      {active && show && t('请在项目发布页核对版本。先保存文稿并退出 Malo，再运行新版安装包。')}
    </output>
  </section>;
}
