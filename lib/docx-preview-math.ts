import JSZip from 'jszip';

const NS = 'http://www.w3.org/1998/Math/MathML';
const OMML = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

/** The preview library omits several OMML nodes. Read and render those from the exact package. */
export async function restoreDocxMath(bytes: Blob, target: Document): Promise<void> {
  const zip = await JSZip.loadAsync(await bytes.arrayBuffer());
  const equations: Element[] = [];
  for (const part of ['word/document.xml', 'word/footnotes.xml']) {
    const file = zip.file(part); if (!file) continue;
    const source = new DOMParser().parseFromString(await file.async('string'), 'application/xml');
    equations.push(...Array.from(source.getElementsByTagNameNS(OMML, 'oMath')));
  }
  const rendered = Array.from(target.querySelectorAll('math'));
  if (rendered.length !== equations.length) throw new Error('实际DOCX公式与预览数量不一致');
  const m = (tag: string, children: (Node | string)[] = []) => {
    const node = target.createElementNS(NS, tag); node.append(...children); return node;
  };
  const property = (node: Element, name: string, fallback = '') => node.getElementsByTagNameNS(OMML, name)[0]?.getAttributeNS(OMML, 'val') ?? fallback;
  function convert(node: Element): Element {
    const children = Array.from(node.children).filter(child => !child.localName.endsWith('Pr'));
    const child = (name: string) => children.find(item => item.localName === name);
    const part = (name: string) => child(name) ? convert(child(name)!) : m('mrow');
    const sequence = () => children.map(convert);
    switch (node.localName) {
      case 'oMath': { const math = m('math', sequence()); math.setAttribute('display', node.parentElement?.localName === 'oMathPara' ? 'block' : 'inline'); return math; }
      case 'r': return m('mi', [node.getElementsByTagNameNS(OMML, 't')[0]?.textContent ?? '']);
      case 't': return m('mi', [node.textContent ?? '']);
      case 'f': {
        const fraction = m('mfrac', [part('num'), part('den')]);
        if (property(node, 'type') === 'noBar') fraction.setAttribute('linethickness', '0');
        return fraction;
      }
      case 'sSub': return m('msub', [part('e'), part('sub')]);
      case 'sSup': return m('msup', [part('e'), part('sup')]);
      case 'sSubSup': return m('msubsup', [part('e'), part('sub'), part('sup')]);
      case 'rad': return property(node, 'degHide') === '1' ? m('msqrt', [part('e')]) : m('mroot', [part('e'), part('deg')]);
      case 'd': return m('mrow', [m('mo', [property(node, 'begChr', '(')]), part('e'), m('mo', [property(node, 'endChr', ')')])]);
      case 'm': return m('mtable', sequence());
      case 'mr': return m('mtr', children.map(item => m('mtd', [convert(item)])));
      case 'nary': {
        const operator = m('mo', [property(node, 'chr', '∫')]);
        const low = property(node, 'subHide') !== '1', high = property(node, 'supHide') !== '1';
        const limits = property(node, 'limLoc') === 'undOvr';
        return m('mrow', [low && high ? m(limits ? 'munderover' : 'msubsup', [operator, part('sub'), part('sup')]) : low ? m(limits ? 'munder' : 'msub', [operator, part('sub')]) : high ? m(limits ? 'mover' : 'msup', [operator, part('sup')]) : operator, part('e')]);
      }
      case 'bar': return m(property(node, 'pos') === 'bot' ? 'munder' : 'mover', [part('e'), m('mo', ['¯'])]);
      case 'acc': return m('mover', [part('e'), m('mo', [property(node, 'chr')])]);
      case 'limLow': return m('munder', [part('e'), part('lim')]);
      case 'limUpp': return m('mover', [part('e'), part('lim')]);
      case 'e': case 'num': case 'den': case 'sub': case 'sup': case 'deg': case 'lim': return m('mrow', sequence());
      default: throw new Error('预览不支持实际DOCX公式节点：' + node.localName);
    }
  }
  equations.forEach((equation, index) => rendered[index].replaceWith(convert(equation)));
}
