// Keep the amount, unit and order of measurements in their original cell.
// English and Chinese labels for the same unit may legitimately be translated.
const units = new Map<string, string>();
const currencyNames: string[] = [];
function registerUnit(id: string, aliases: string, currency = false) {
  for (const alias of aliases.split('|')) {
    units.set(alias, id);
    if (currency) currencyNames.push(alias);
    if (/^[a-z][a-z ]{3,}$/u.test(alias)) {
      const titled = alias[0].toUpperCase() + alias.slice(1);
      units.set(titled, id);
      if (currency) currencyNames.push(titled);
    }
  }
}
for (const [id, names] of [
  ['CNY', 'CNY|RMB|人民币|人民幣|元|圆|圓|yuan|renminbi'],
  ['USD', 'USD|US$|美元|美金|US dollars|US dollar'],
  ['EUR', 'EUR|€|欧元|歐元|euros|euro'],
  ['GBP', 'GBP|£|英镑|英鎊|pounds sterling'],
  ['JPY', 'JPY|日元|日圓|yen'],
  ['HKD', 'HKD|HK$|港币|港幣|港元|Hong Kong dollars'],
  ['$', '$|dollars|dollar'],
  ['¥', '¥'],
])
  registerUnit(id, names, true);
for (const [id, names] of [
  ['kg', 'kg|公斤|千克|kilogram|kilograms'],
  ['g', 'g|克|公克|gram|grams'],
  ['mg', 'mg|毫克|milligram|milligrams'],
  ['µg', 'μg|微克|microgram|micrograms'],
  ['t', 't|吨|噸|tonne|tonnes'],
  ['L', 'L|l|升|公升|litre|litres|liter|liters'],
  ['mL', 'mL|ml|毫升|millilitre|millilitres|milliliter|milliliters'],
  ['m', 'm|米|公尺|metre|metres|meter|meters'],
  ['km', 'km|公里|千米|kilometre|kilometres|kilometer|kilometers'],
  ['cm', 'cm|厘米|公分|centimetre|centimetres|centimeter|centimeters'],
  ['mm', 'mm|毫米|公釐|millimetre|millimetres|millimeter|millimeters'],
  ['m2', 'm2|平方米|平方公尺|square meters|square metres'],
  ['m3', 'm3|立方米|立方公尺|cubic meters|cubic metres'],
  ['s', 's|秒|second|seconds'],
  ['ms', 'ms|毫秒|millisecond|milliseconds'],
  ['min', 'min|分钟|分鐘|minute|minutes'],
  ['h', 'h|小时|小時|hour|hours'],
  ['d', '天|日|day|days'],
  ['°C', '°C|摄氏度|攝氏度|degrees Celsius'],
  ['°F', '°F|华氏度|華氏度|degrees Fahrenheit'],
  ['%', '%|percent|per cent'],
  ['‰', '‰|per mille'],
  ['W', 'W|瓦|瓦特|watt|watts'],
  ['kW', 'kW|千瓦|瓩|kilowatt|kilowatts'],
  ['MW', 'MW|兆瓦|megawatt|megawatts'],
  ['kWh', 'kWh|千瓦时|千瓦時|千瓦小时|kilowatt-hours'],
  ['V', 'V|伏|伏特|volt|volts'],
  ['Pa', 'Pa|帕|帕斯卡|pascal|pascals'],
  ['kPa', 'kPa|千帕|kilopascal|kilopascals'],
  ['MPa', 'MPa|兆帕|megapascal|megapascals'],
  ['nm', 'nm|纳米|奈米|nanometer|nanometers'],
  ['people', '人|people|person|persons'],
  ['item', '个|個|件|item|items'],
])
  registerUnit(id, names);
const alternatives = (names: Iterable<string>) =>
  [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^$(){}|[\]\\]/gu, '\\$&'))
    .join('|');
const currencyBefore = new RegExp(
  '(' + alternatives(currencyNames) + ')\\s*$',
  'u',
);
const unitAfter = new RegExp(
  '^\\s*(' + alternatives(units.keys()) + ')(?![a-zA-Z\\d])',
  'u',
);
const scaleAfter = /^\s*(万亿|萬億|千万|千萬|百万|百萬|十万|十萬|千|万|萬|亿|億|thousand\b|million\b|billion\b|trillion\b)\s*/iu;
const scales: Record<string, number> = {
  千: 3,
  万: 4,
  萬: 4,
  亿: 8,
  億: 8,
  thousand: 3,
  million: 6,
  billion: 9,
  trillion: 12,
  十万: 5, 十萬: 5, 百万: 6, 百萬: 6, 千万: 7, 千萬: 7, 万亿: 12, 萬億: 12,
};

function decimalAmount(raw: string, power: number) {
  const value = raw.replace('−', '-');
  // UI languages use a comma for grouped thousands. Preserve other punctuation explicitly.
  const decimal = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(value)
    ? value.replaceAll(',', '')
    : value;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/u.exec(decimal);
  if (!match) return decimal + 'e' + power;
  const fraction = match[3] ?? '',
    digits = (match[2] + fraction).replace(/^0+/u, '');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/u, '');
  return (
    (match[1] === '-' ? '-' : '') +
    significant +
    'e' +
    (power - fraction.length + digits.length - significant.length)
  );
}

export function measurements(text: string) {
  const value = text.normalize('NFKC').replace(/\s+/gu, ' ');
  const values: string[][] = [];
  const numbers = /[+−-]?\d+(?:[.,]\d+)*/gu;
  for (let match = numbers.exec(value); match; match = numbers.exec(value)) {
    const previous = value.slice(Math.max(0, match.index - 24), match.index);
    const prefix = currencyBefore.exec(previous);
    const tail = value.slice(numbers.lastIndex, numbers.lastIndex + 100);
    const scale = scaleAfter.exec(tail);
    const suffix = unitAfter.exec(tail.slice(scale?.[0].length ?? 0));
    // “千克” is a unit in its own right; do not interpret its first character as a scale.
    const whole = unitAfter.exec(tail);
    const unit = whole ?? suffix,
      scaled = whole ? undefined : scale;
    const measure = unit ? units.get(unit[1])! : undefined,
      currency = prefix ? units.get(prefix[1]) : undefined;
    let consumed = (scaled?.[0].length ?? 0) + (unit?.[0].length ?? 0);
    const beforeCurrency = prefix ? previous.slice(0, prefix.index) : '';
    const negative =
      (currency && /[−-]\s*$/u.test(beforeCurrency)) ||
      (match.index < 32 &&
        (currency || (unit && currencyNames.includes(unit[1]))) &&
        value.slice(0, match.index - (prefix?.[0].length ?? 0)).trim() ===
          '(' &&
        value.slice(numbers.lastIndex + consumed).trim() === ')');
    const signature = [
      decimalAmount(
        negative && /^\d/u.test(match[0]) ? '-' + match[0] : match[0],
        scaled ? scales[scaled[1].toLowerCase()] : 0,
      ),
    ];
    if (currency && currency !== measure) signature.push(currency);
    if (measure) signature.push(measure);
    // Preserve a compound unit such as kg/day, including an unchanged unknown symbol.
    const rate = /^\s*(?:\/|per\s+)\s*/iu.exec(tail.slice(consumed));
    if (rate && measure) {
      const denominator = tail.slice(consumed + rate[0].length);
      const known = unitAfter.exec(denominator);
      const raw =
        known?.[0] ?? /^[a-zA-Zμ°\p{Script=Han}]+/u.exec(denominator)?.[0];
      if (raw) {
        signature.push('/' + (known ? units.get(known[1]) : raw));
        consumed += rate[0].length + raw.length;
      }
    }
    if (
      !measure &&
      !currency &&
      !scaled &&
      match.index === 0 &&
      /^\s*(?:[A-Za-zμ°][A-Za-zμ°/²³]*|[\p{Script=Han}]{1,5})$/u.test(tail) &&
      tail.length === value.length - numbers.lastIndex
    )
      signature.push(tail.trim());
    numbers.lastIndex += consumed;
    values.push(signature);
  }
  return values.map(item => JSON.stringify(item));
}

export function cellSignature(text: string) {
  return text ? '[' + measurements(text).join(',') + ']' : 'empty';
}


// In an extraction the wording must be literal, even when two measurements
// would be equivalent for a translation. Inspect outside the quoted substring.
export function matchesLiteralAmount(source: string, start: number, value: string, unit: string | null,
  quoteStart: number, quoteEnd: number) {
  const before = source.slice(Math.max(0, start - 80), start);
  const numeric = /\p{Nd}/u.test(value);
  const amount = /^[+−-]?\p{Nd}+(?:[.,，．]\p{Nd}+|[ \u00a0\u202f]\p{Nd}{3}(?!\p{Nd}))*(?:[eE][+-]?\d+)?/u.exec(value)?.[0];
  if (amount && amount.length < value.length) {
    const attached = value.slice(amount.length);
    const scale = scaleAfter.exec(attached);
    // A value sometimes includes its whole unit or a scale such as 12.5万.
    // Validate it as one measurement, including the characters after the quote.
    if (unit !== null) {
      if (scale?.[0] !== attached || unitAfter.test(source.slice(start + amount.length))) return false;
    } else if ((scale || unitAfter.test(attached)) && !/[,，。；;!\n]/u.test(attached)) {
      unit = attached.trim();
      value = amount;
    }
  }
  const end = start + value.length;
  const tail = source.slice(end, end + 160);
  if (numeric) {
    const left = before.normalize('NFKC'), right = tail.normalize('NFKC');
    if (/^[+−\-\p{Nd}]/u.test(value) && /(?:[\p{Nd}]|[\p{Nd}][,.]|[+−-]\s*|[\p{Nd}][eE][+-]?)$/u.test(left)) return false;
    if (/\p{Nd}$/u.test(value) && /^(?:\p{Nd}|[,.]\p{Nd}|[eE][+-]?\d)/u.test(right)) return false;
    if (amount && /^\d{3}(?!\d)/u.test(amount) && /(?:^|[^\d])\d{1,3} $/u.test(left)) return false;
    if (amount === value && /^ \d{3}(?!\d)/u.test(right)) return false;
    if (amount === value && /^[-‑][A-Za-z0-9]/u.test(tail)) return false;
    // Never strip the start or end of a mixed identifier.
    if (/^[A-Za-z0-9]/u.test(value) && /[A-Za-z_]$/u.test(before) && !currencyBefore.test(before)) return false;
    if (/[a-z\d]$/iu.test(value) && /^[_A-Za-z]/u.test(tail) && !unitAfter.test(tail)) return false;
    const prefix = currencyBefore.exec(before);
    if (prefix && /[−-]\s*$/u.test(before.slice(0,prefix.index))) return false;
    if (/^\s*[/／]\s*[A-Za-z\p{Script=Han}]/u.test(tail) && /[A-Za-z\p{Script=Han}]$/u.test(value)) return false;
  }
  const scale = !unitAfter.test(tail) && scaleAfter.exec(tail);
  const suffix = unitAfter.exec(tail.slice(scale ? scale[0].length : 0));
  if (unit === null) {
    return !numeric || !/\p{Nd}$/u.test(value) || (!scale && !suffix && !currencyBefore.test(before.normalize('NFKC'))
      && !unitAfter.test(tail.normalize('NFKC')));
  }
  const after = tail.trimStart();
  const prefix = currencyBefore.exec(before);
  if (prefix && prefix[1] === unit && !/[\r\n]/u.test(prefix[0]) && start - prefix[0].length >= quoteStart && !scale && !suffix) {
    return !/[(（]\s*$/u.test(before.slice(0,prefix.index)) || !/^\s*[)）]/u.test(tail);
  }
  if (!after.startsWith(unit) || end + tail.length - after.length + unit.length > quoteEnd
      || /[\r\n]/u.test(tail.slice(0,tail.length-after.length+unit.length))) return false;
  const remainder = after.slice(unit.length);
  if (/^\s*(?:[/／]|per\s+)|^[A-Za-z²³\d]/iu.test(remainder)) return false;
  const measured = tail.slice(0, (scale ? scale[0].length : 0) + (suffix?.[0].length ?? 0)).trim();
  if (measured && measured !== unit) {
    if (!unit.startsWith(measured)) return false;
    const rate = /^\s*(?:[/／]|per\s+)\s*/iu.exec(after.slice(measured.length));
    if (!rate) return false;
    const denominator = measured.length + rate[0].length;
    const known = unitAfter.exec(after.slice(denominator));
    if (denominator >= unit.length || (known && !unit.slice(denominator).startsWith(known[1]))) return false;
  }
  return !numeric || !/[(（]\s*$/u.test(before) || !/^\s*[)）]/u.test(remainder) || !currencyNames.includes(unit);
}
