import { displayReflowLabel } from './html-reader-content';

// Only the DOCX renderer creates these titled elements. Never scan imported HTML,
// an author's text, or a quoted passage for words that look like interface labels.
export function localizeDocxLabels(root: HTMLElement, t: (key: string) => string) {
  for (const element of root.querySelectorAll<HTMLElement>('span[title], ins[title], del[title], td[title]')) {
    const title = element.title;
    const node = element.firstChild;
    if (node instanceof Text) {
      const marker = node.data.match(/^〔(插入|删除|移入|移出|插入单元格|删除单元格|属性修订|文本框文字|替代内容|原生公式，暂未渲染|保留对象，暂未呈现)〕/);
      if (marker) {
        const label = t(marker[0]);
        displayReflowLabel(node, marker[0], label);
        if (title === marker[1] || title.startsWith(marker[1] + ' · ')) {
          element.title = label.slice(1, -1) + title.slice(marker[1].length);
          continue;
        }
      } else if (title === '资源缺失、不支持或未通过解码预算；不请求外部资源。') {
        const image = node.data.match(/^〔图片(?:：([\s\S]*))?，暂不可显示〕$/);
        if (image) displayReflowLabel(node, image[0], image[1]
          ? t('〔图片：{alt}，暂不可显示〕').replace('{alt}', () => image[1])
          : t('〔图片，暂不可显示〕'));
      } else {
        const note = node.data.match(/^〔(脚注|尾注|批注)(.*)〕$/);
        if (note) displayReflowLabel(node, note[0], t('〔' + note[1] + '{id}〕').replace('{id}', () => note[2]));
      }
    }
    element.title = t(title);
  }
}
