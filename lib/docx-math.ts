import { ImportedXmlComponent, Math as WordMath, MathRun, type XmlComponent } from 'docx';
import type { ExportResourceIssue } from './export-resource-issue';

export class DocxFormulaError extends Error {
  issue?: ExportResourceIssue;
  constructor(public readonly formula: string, public readonly reason: string, public readonly line?: number) {
    super(`公式${line ? `（第${line}行）` : ''}无法转换为可编辑Word公式：${reason} · ${formula}`);
    this.name = 'DocxFormulaError';
  }
}

const element = (name: string, children: XmlComponent[] = [], value?: string) => {
  const result = new ImportedXmlComponent('m:' + name, value === undefined ? undefined : { 'm:val': value });
  children.forEach(child => result.push(child));
  return result;
};
const property = (name: string, value: string) => element(name, [], value);

/** Convert the actual KaTeX MathML tree. Unknown nodes fail; never rasterize math. */
export function docxMath(math: Element, line?: number): WordMath {
  const formula = math.querySelector('annotation')?.textContent ?? math.textContent ?? '';
  const fail = (reason: string): never => { throw new DocxFormulaError(formula, reason, line); };
  const expression = (name: string, children: Element[]) => element(name, sequence(children));
  function sequence(children: Element[]): XmlComponent[] {
    const result: XmlComponent[] = [];
    for (let index = 0; index < children.length; index++) {
      const node = children[index], parts = Array.from(node.children), tag = node.localName;
      if (['msubsup', 'munderover', 'msub', 'munder', 'msup', 'mover'].includes(tag) &&
          parts[0]?.localName === 'mo' && /^[∑∏∫∬∭⋃⋂]$/.test(parts[0].textContent ?? '')) {
        const lower = ['msup', 'mover'].includes(tag) ? [] : [parts[1]];
        const upper = ['msub', 'munder'].includes(tag) ? [] : [parts[tag === 'msubsup' || tag === 'munderover' ? 2 : 1]];
        result.push(element('nary', [element('naryPr', [property('chr', parts[0].textContent!), property('limLoc', tag.includes('under') ? 'undOvr' : 'subSup'), property('grow', '1'), property('subHide', lower.length ? '0' : '1'), property('supHide', upper.length ? '0' : '1')]), expression('sub', lower), expression('sup', upper), expression('e', children.slice(index + 1))]));
        break;
      }
      result.push(...convert(node));
    }
    return result;
  }
  function convert(node: Element): XmlComponent[] {
    const tag = node.localName, children = Array.from(node.children);
    const requireCount = (count: number) => { if (children.length !== count) fail('无效的' + tag); };
    switch (tag) {
      case 'annotation': return [];
      case 'semantics': return children.length ? convert(children[0]) : fail('空公式');
      case 'math': case 'mstyle': case 'mtd': return sequence(children);
      case 'mrow': {
        if (children[0]?.localName === 'mo' && children[0].getAttribute('fence') === 'true') {
          const opening = children[0].textContent ?? '', tail = children.at(-1)!;
          const closing = children.length > 1 && tail.localName === 'mo' && tail.getAttribute('fence') === 'true';
          return [element('d', [element('dPr', [property('begChr', opening), property('endChr', closing ? tail.textContent ?? '' : ''), property('grow', '1')]), expression('e', children.slice(1, closing ? -1 : undefined))])];
        }
        return sequence(children);
      }
      case 'mi': case 'mn': case 'mo': case 'mtext': {
        const value = node.textContent ?? '', variant = node.getAttribute('mathvariant');
        if (!variant) return [new MathRun(value)];
        if (!['normal', 'bold', 'italic', 'bold-italic', 'double-struck', 'script', 'fraktur', 'sans-serif', 'monospace'].includes(variant)) return fail('不支持字体变体' + variant);
        const style = variant === 'bold' ? 'b' : variant === 'bold-italic' ? 'bi' : variant === 'italic' ? 'i' : 'p';
        const family: Record<string, string> = { 'double-struck': 'double-struck', script: 'script', fraktur: 'fraktur', 'sans-serif': 'sans-serif', monospace: 'monospace' };
        const run = element('r', [element('rPr', [property('sty', style), ...(family[variant] ? [property('scr', family[variant])] : [])])]);
        const text = new ImportedXmlComponent('m:t', { 'xml:space': 'preserve' }); text.push(value); run.push(text);
        return [run];
      }
      case 'mspace': return [new MathRun(' ')];
      case 'mfrac':
        requireCount(2);
        return [element('f', [...(node.getAttribute('linethickness') === '0px' ? [element('fPr', [property('type', 'noBar')])] : []), expression('num', [children[0]]), expression('den', [children[1]])])];
      case 'msup': case 'msub': case 'msubsup': {
        requireCount(tag === 'msubsup' ? 3 : 2);
        return [element({ msup: 'sSup', msub: 'sSub', msubsup: 'sSubSup' }[tag], [expression('e', [children[0]]), ...(tag !== 'msup' ? [expression('sub', [children[1]])] : []), ...(tag !== 'msub' ? [expression('sup', [children[tag === 'msubsup' ? 2 : 1]])] : [])])];
      }
      case 'msqrt': case 'mroot':
        if (tag === 'mroot') requireCount(2);
        return [element('rad', [element('radPr', [property('degHide', tag === 'msqrt' ? '1' : '0')]), expression('deg', tag === 'mroot' ? [children[1]] : []), expression('e', tag === 'mroot' ? [children[0]] : children)])];
      case 'mtable': {
        const rows = children.map(row => {
          if (row.localName !== 'mtr' || Array.from(row.children).some(cell => cell.localName !== 'mtd')) fail('不支持的矩阵行');
          return element('mr', Array.from(row.children).map(cell => expression('e', Array.from(cell.children))));
        });
        return [element('m', rows)];
      }
      case 'mover': case 'munder': {
        requireCount(2);
        if (/[⏞⏟]/u.test(children[1].textContent ?? '')) return fail('暂不支持上/下花括号，请改写公式');
        if (node.getAttribute('accent') === 'true' || node.getAttribute('accentunder') === 'true') {
          const accent = children[1].textContent ?? '';
          if (accent === '¯' || accent === '‾' || accent === '_') return [element('bar', [element('barPr', [property('pos', tag === 'munder' ? 'bot' : 'top')]), expression('e', [children[0]])])];
          if (!['^', 'ˆ', '→', '˙', '¨', '~', '˜'].includes(accent)) return fail('不支持的重音' + accent);
          return [element('acc', [element('accPr', [property('chr', accent)]), expression('e', [children[0]])])];
        }
        return [element(tag === 'munder' ? 'limLow' : 'limUpp', [expression('e', [children[0]]), expression('lim', [children[1]])])];
      }
      default: return fail('不支持的MathML节点' + tag);
    }
  }
  const result = new WordMath({ children: [] });
  convert(math).forEach(child => result.addChildElement(child));
  return result;
}
