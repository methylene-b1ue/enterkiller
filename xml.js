// 원문 위치(offset)를 보존하는 최소 XML 파서.
// DOM을 다시 직렬화하면 손대지 않은 부분까지 바뀔 수 있어, 원문 문자열을 구간 단위로
// 고치기 위해 직접 파싱한다. 브라우저와 Node에서 같은 코드가 동작한다.

export class XmlError extends Error {}

const NAME = /[^\s/>=<"'&]+/y;
const SPACE = /\s*/y;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s) {
  return s.replace(/&([^;&<]*)(;?)/g, (whole, body, semi) => {
    if (semi) {
      if (Object.hasOwn(NAMED, body)) return NAMED[body];
      const m = /^#(?:x([0-9a-fA-F]+)|(\d+))$/.exec(body);
      if (m) {
        const code = parseInt(m[1] ?? m[2], m[1] ? 16 : 10);
        if (code <= 0x10ffff) return String.fromCodePoint(code);
      }
    }
    throw new XmlError(`잘못된 문자 참조: ${whole.slice(0, 20)}`);
  });
}

export const escapeText = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');

/**
 * @returns 루트 요소. 요소: { name, local, ns, attrs, children, start, openEnd,
 *   closeStart, end }. 텍스트: { text, start, end }.
 */
export function parseXml(src) {
  let pos = 0;
  let root = null;
  const stack = [];

  const fail = (what) => {
    throw new XmlError(`${what} (위치 ${pos})`);
  };
  const match = (re) => {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) return null;
    pos = re.lastIndex;
    return m[0];
  };
  const skipPast = (marker) => {
    const i = src.indexOf(marker, pos);
    if (i < 0) fail('끝나지 않은 구문');
    pos = i + marker.length;
  };
  const addText = (text, start, end) => {
    if (stack.length) stack.at(-1).children.push({ text, start, end });
    else if (text.trim()) fail('루트 밖의 텍스트');
  };

  while (pos < src.length) {
    const start = pos;
    if (src[pos] !== '<') {
      const next = src.indexOf('<', pos);
      pos = next < 0 ? src.length : next;
      addText(decodeEntities(src.slice(start, pos)), start, pos);
    } else if (src.startsWith('<!--', pos)) {
      skipPast('-->');
    } else if (src.startsWith('<![CDATA[', pos)) {
      skipPast(']]>');
      addText(src.slice(start + 9, pos - 3), start, pos);
    } else if (src.startsWith('<?', pos)) {
      skipPast('?>');
    } else if (src.startsWith('<!', pos)) {
      fail('DTD는 지원하지 않음');
    } else if (src[pos + 1] === '/') {
      pos += 2;
      const name = match(NAME);
      match(SPACE);
      const el = stack.pop();
      if (!el || el.name !== name || src[pos] !== '>') fail('태그 짝이 맞지 않음');
      pos += 1;
      el.closeStart = start;
      el.end = pos;
    } else {
      pos += 1;
      const name = match(NAME) ?? fail('태그 이름 없음');
      const attrs = {};
      let selfClosing = false;
      for (;;) {
        const space = match(SPACE);
        if (src[pos] === '>') { pos += 1; break; }
        if (src.startsWith('/>', pos)) { pos += 2; selfClosing = true; break; }
        if (!space) fail('속성 구문 오류');
        const key = match(NAME) ?? fail('속성 이름 없음');
        match(SPACE);
        if (src[pos] !== '=') fail('속성에 값이 없음');
        pos += 1;
        match(SPACE);
        const quote = src[pos];
        if (quote !== '"' && quote !== "'") fail('따옴표 없음');
        const close = src.indexOf(quote, pos + 1);
        if (close < 0) fail('끝나지 않은 속성');
        const raw = src.slice(pos + 1, close);
        if (raw.includes('<') || Object.hasOwn(attrs, key)) fail('속성 오류');
        attrs[key] = decodeEntities(raw);
        pos = close + 1;
      }

      const parent = stack.at(-1);
      let scope = parent?.scope ?? { xml: 'http://www.w3.org/XML/1998/namespace' };
      const declared = Object.keys(attrs).filter((k) => k === 'xmlns' || k.startsWith('xmlns:'));
      if (declared.length) {
        scope = { ...scope };
        for (const k of declared) scope[k.slice(6)] = attrs[k];
      }
      const colon = name.indexOf(':');
      const prefix = colon < 0 ? '' : name.slice(0, colon);
      if (prefix && !Object.hasOwn(scope, prefix)) fail('선언되지 않은 접두사');
      const el = {
        name, prefix, local: name.slice(colon + 1), ns: scope[prefix] ?? '',
        attrs, scope, children: [], start, openEnd: pos, closeStart: pos, end: pos,
      };
      if (parent) parent.children.push(el);
      else if (root) fail('루트가 둘 이상');
      else root = el;
      if (!selfClosing) {
        if (stack.length > 200) fail('중첩이 너무 깊음');
        stack.push(el);
      }
    }
  }
  if (stack.length || !root) fail('닫히지 않은 태그');
  return root;
}
