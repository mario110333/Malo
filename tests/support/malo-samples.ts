// 第七组在同一窗口运行。隔离偏好只用于复现样图，产品默认排版独立测试。
export const names = [
  ['城市采录手记','清晨沿河散步','桥下旧书市场','街角修琴师傅','声音地图草稿','展览路线说明'],
  ['旧站口述记录','末班司机访谈','车站广播摘录','雨天站台录音','信号楼值班簿','站台时刻校对'],
];

const city = [
  '# 城市采录手记',
  '从河边到车站，步行只要二十分钟。为了听清这座城醒来的次序，我们把同一条路走了三遍。',
  '## 从哪里出发',
  '清晨从[旧车站](旧车站.md)开始，沿着石阶走到河边。桥下的书摊刚刚支起布篷，旧书的纸页在风里轻轻翻动。',
  '## 听谁讲述',
  '在街区的另一头，修琴师傅拧紧最后一根弦。他停了一会儿，让我们听木头里留下的余音。',
  '## 把声音留下来',
  '我们给每段录音写下时间和地点，也记下声音停住以后，周围还有什么。整理好的片段放进了[声音地图](声音地图.md)。',
];
const station = [
  '# 旧站口述记录',
  '铁门外的木棉已经开了。候车室空着，检票口上方还挂着那只旧钟。',
  '## 站台的钟',
  '清晨六点，钟声在空荡的候车室里回响。先是很轻的咔嗒，接着才是悠长的一声。',
  '## 站台广播',
  '老站长说，过去总要等钟声落下，才开始念下一班车的去向。地名一个接着一个，像一条慢慢展开的路。',
  '## 最后一班车',
  '列车驶过河桥，广播停了。录音的最后几秒，还能听到远处的钟声。',
];

function tinyArticle(right:boolean) {
  const prefix = right ? ['# 旧站','清晨，旧站的钟刚响过六下。','第一班车进站了。'] : ['# 采录','清晨，桥下的书摊刚开门。','风吹过，纸页轻响。'];
  return [
    ...prefix, right ? '# 车站录音索引' : '# 街区采录索引',
    '清晨的两段录音已按地点归档。',
    ['|地点|时长|采录人|录音设备|底噪|','|---|---|---|---|---|',
      '|'+(right?'旧车站|02:16':'桥下书市|01:38')+'|林知|立体声麦克风|风声|',
      '|'+(right?'候车室|03:24':'修琴铺|01:07')+'|沈禾|便携录音机|车流|'].join('\n'),
    'https://archive.example.org/field/early-morning/'+(right?'old-railway-platform':'old-book-market')+'/ambient-recording-042',
    right ? '最后一段，留给远去的列车。' : '等最后一声琴音散去，再停下录音。',
  ];
}

export function groupSeven(layout:'full'|'medium'|'tiny'|'single', theme='light', ratio=50) {
  const tiny = layout === 'tiny';
  const group = (side:number) => ({tabs:names[side].map((_,i)=>({id:side+'-'+i})),current:0});
  const imported = names.flatMap((row,side)=>row.map((label,i)=>{
    const dirty = (!i && (tiny || !side)) || (side && i===5 && layout!=='single');
    const body = i ? ['# '+label,'第 '+i+' 篇录音'] : tiny ? tinyArticle(!!side) : side ? station : city;
    const text = body.join('\n\n');
    return {id:side+'-'+i,name:label+'.md',addedAt:10*side+i,origin:'本地导入',
      content:dirty ? '# '+label : text, draft:dirty ? text : undefined};
  }));
  return {
    activeId:'0-0', imported,
    // The medium plate's w5-small rule outranks its 16.8 px declaration.
    settings:{theme,fontSize:tiny || layout==='medium'?16:18.1,lineHeight:tiny?170:layout==='medium'?181:186},
    comparison:{left:'0-0',right:'1-0',focus:'left',ratio,sync:false,positions:{}},
    tabSession:{left:group(0), right:layout==='single'?undefined:group(1)},
  };
}
