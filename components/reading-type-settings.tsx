import { useEffect, useState } from 'react';
import { nativeWeight, type Settings } from '@/lib/settings';
import { MaloIcon } from './malo-icon';

const fonts = {
  sans: ['无衬线', 'Noto Sans SC Variable'],
  serif: ['有衬线', 'Noto Serif SC Variable'],
  kai: ['楷体', 'KaiTi', 'STKaiti', 'Kaiti SC'],
  fangsong: ['仿宋', 'FangSong', 'STFangsong'],
  smiley: ['得意黑', 'Smiley Sans'],
};
const weights = Array.from({length:15}, (_,i) => 200 + i*50);
const names:Record<number,string> = {
  200:'特细',300:'细体',400:'常规',500:'中等',600:'半粗',700:'粗体',800:'特粗',900:'黑体',
};
const systemFont = (font: Settings['font']) => font === 'kai' || font === 'fangsong';

// Local probes are limited to the font the user just selected. FontFaceSet.check
// alone answers true when no system face exists and a fallback can be used.
async function available(font: Settings['font']) {
  const [, ...families] = fonts[font];
  if (!systemFont(font)) {
    const loaded = await document.fonts.load('400 18px "' + families[0] + '"','旧站钟声');
    return !!loaded.length;
  }
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return false;
  const width = (family:string) => {
    ctx.font = '48px ' + family;
    return ctx.measureText('旧站钟声 Malo 138').width;
  };
  return families.some(name => ['monospace','sans-serif','serif'].some(fallback =>
    width('"' + name + '",' + fallback) !== width(fallback)));
}

export function ReadingTypeSettings({settings, update, t}:{
  settings: Settings; update: (patch:Partial<Settings>)=>void; t:(key:string)=>string;
}) {
  const {font, fontSize, lineHeight} = settings;
  const fixed = nativeWeight(font);
  const weight = fixed ? 400 : settings.fontWeight;
  const [missing, setMissing] = useState<string>();
  useEffect(() => {
    let stale = false;
    void available(font).catch(() => false).then(found => {
      if (!stale) setMissing(found ? undefined : font);
    });
    return () => { stale = true; };
  }, [font]);
  const hint = missing === font ? '本机缺少此字体，已使用备用字体。' :
    systemFont(font) ? '使用原生字重，缺字时自动补全。' : fixed ? '此字体仅提供原生字重。' : '';
  return <>
    <div className="font-preview" aria-label={t('字体示例')}>
      <div className="markdown-body font-preview-scroll" style={{fontSize,lineHeight:lineHeight/100,fontWeight:weight}}>
        <strong>{t('站台的钟')}</strong>
        <p>{t('清晨六点，钟声在空荡的候车室里回响。')}</p>
        <div lang="en">Field Notes　·　06:00 <span className="sample-math"><i>T</i> = 42 + 38 + 55 = 135 s</span></div>
      </div>
    </div>
    <div className="reading-fonts">
      <label>{t('正文字体')}
        <span><select value={font} aria-label={t('正文字体')}
          onChange={event=>update({font:event.target.value as Settings['font']})}>
          {Object.entries(fonts).map(([id, [label]]) => <option key={id} value={id}>{t(label)}</option>)}
        </select><MaloIcon name="document" size={15}/></span>
      </label>
      <label>{t('字重')}
        <span><select value={weight} aria-label={t('字重')} id="settings-font-weight" disabled={fixed}
          onChange={event=>update({fontWeight:Number(event.target.value)})}>
          {!fixed && !weights.includes(weight) && <option value={weight}>{weight}</option>}
          {fixed ? <option value="400">{t('原生字重')}</option> :
            weights.map(n=><option key={n} value={n}>{names[n] ? t(names[n])+'　' : ''}{n}</option>)}
        </select><MaloIcon name="document" size={15}/></span>
      </label>
    </div>
    <output className="reading-font-hint">{hint && t(hint)}</output>
  </>;
}
