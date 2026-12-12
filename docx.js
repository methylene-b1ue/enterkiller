// docx 줄바꿈 잇기. word/document.xml에서 합치는 문단 구간만 다시 쓰고,
// 나머지 XML과 다른 파트(이미지, 머리글, 스타일 등)는 원본 그대로 둔다.
import { parseXml, escapeText, XmlError } from './xml.js';
import { readZip, extract, replaceContent, writeZip, ZipError } from './zip.js';
import { MODES } from './convert.js';

export class DocxError extends Error {}

const MAIN_NS = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const HEADING_NAME = /^(heading ?\d|title|subtitle|제목( ?\d)?|부제|toc( ?(\d|heading))?)$/i;

// ---------- XML 탐색 ----------

const elements = (el) => el.children.filter((c) => c.name !== undefined);
const isW = (el, local) => el.local === local && MAIN_NS.has(el.ns);
const child = (el, local) => el && elements(el).find((c) => isW(c, local));
// 속성은 접두사와 무관하게 local 이름으로 찾는다.
const attr = (el, local) => {
  if (!el) return undefined;
  const key = Object.keys(el.attrs).find((k) => k === local || k.endsWith(`:${local}`));
  return key && el.attrs[key];
};
// <w:pageBreakBefore w:val="0"/> 같은 꺼진 토글을 켜진 것으로 보지 않는다.
const isOn = (el) => !!el && !['0', 'false', 'off', 'none'].includes(attr(el, 'val'));
function* descendants(el) {
  for (const c of elements(el)) {
    yield c;
    yield* descendants(c);
  }
}

// ---------- 스타일 ----------

function readStyles(stylesXml) {
  const map = new Map();
  let defaultId;
  if (stylesXml) {
    for (const style of elements(parseXml(stylesXml))) {
      if (!isW(style, 'style') || attr(style, 'type') !== 'paragraph') continue;
      const id = attr(style, 'styleId');
      const pPr = child(style, 'pPr');
      map.set(id, {
        name: attr(child(style, 'name'), 'val'),
        basedOn: attr(child(style, 'basedOn'), 'val'),
        pPr,
      });
      if (['1', 'true', 'on'].includes(attr(style, 'default'))) defaultId = id;
    }
  }
  return { map, defaultId };
}

// 문단 직접 서식 → 스타일 → 부모 스타일 순으로 적용되는 속성을 찾는다.
function paragraphProps(pPr, styles) {
  const styleId = attr(child(pPr, 'pStyle'), 'val') ?? styles.defaultId;
  const chain = [pPr];
  const names = [styleId];
  const seen = new Set();
  for (let id = styleId; id !== undefined && !seen.has(id); ) {
    seen.add(id);
    const style = styles.map.get(id);
    if (!style) break;
    chain.push(style.pPr);
    names.push(style.name);
    id = style.basedOn;
  }
  const first = (get) => chain.map((p) => p && get(p)).find((v) => v !== undefined);
  const outline = first((p) => attr(child(p, 'outlineLvl'), 'val'));
  const numId = first((p) => attr(child(child(p, 'numPr'), 'numId'), 'val'));
  const pageBreak = first((p) => child(p, 'pageBreakBefore'));
  return {
    heading:
      (outline !== undefined && Number(outline) < 9) ||
      names.some((n) => n && HEADING_NAME.test(n)),
    list: numId !== undefined && numId !== '0',
    pageBreakBefore: isOn(pageBreak),
    frame: first((p) => child(p, 'framePr')) !== undefined,
  };
}

// ---------- 문단 분석 ----------

const TRANSPARENT = new Set([
  'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd',
  'proofErr', 'permStart', 'permEnd', 'commentReference', 'lastRenderedPageBreak',
]);
const CONTAINERS = new Set(['hyperlink', 'fldSimple', 'sdt', 'sdtContent', 'smartTag', 'customXml', 'dir', 'bdo']);
const TRACKED = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'cellIns', 'cellDel', 'cellMerge', 'numberingChange']);

// 안전하게 옮기기 어려운 요소. 이 표시가 있는 블록은 통째로 보존하고 알린다.
function hazards(block) {
  const found = new Set();
  for (const el of [block, ...descendants(block)]) {
    if (MAIN_NS.has(el.ns)) {
      if (TRACKED.has(el.local) || el.local.endsWith('Change')) found.add('tracked');
      else if (el.local === 'footnoteReference' || el.local === 'endnoteReference') found.add('footnote');
      else if (el.local === 'txbxContent') found.add('textbox');
      else if (el.local === 'pict' || el.local === 'object') {
        const absolute = [...descendants(el)].some((d) => /position\s*:\s*absolute/.test(d.attrs.style ?? ''));
        if (absolute) found.add('floating');
      }
    } else if (el.local === 'anchor' || el.local === 'AlternateContent') {
      found.add('floating'); // 문단 기준으로 배치되는 그림·도형
    }
  }
  return found;
}

/** 문단 내용을 문서 순서의 조각(글자, 탭, 줄바꿈, 기타 개체)으로 펼친다. */
function inlineAtoms(paragraph) {
  const atoms = [];
  const visitRun = (run, inLink) => {
    const rPr = child(run, 'rPr');
    for (const el of elements(run)) {
      const base = { el, rPr, inLink };
      if (el === rPr || TRANSPARENT.has(el.local)) continue;
      if (isW(el, 't')) {
        let text = el.children.map((c) => c.text ?? '').join('');
        // preserve가 없으면 Word도 앞뒤 XML 공백을 버린다.
        if (el.attrs['xml:space'] !== 'preserve') text = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
        atoms.push({ ...base, kind: 'text', text });
      } else if (isW(el, 'tab')) atoms.push({ ...base, kind: 'tab' });
      else if (isW(el, 'cr') || (isW(el, 'br') && ['textWrapping', undefined].includes(attr(el, 'type')))) {
        atoms.push({ ...base, kind: 'break' });
      } else atoms.push({ ...base, kind: 'solid' });
    }
  };
  const visit = (parent, inLink) => {
    for (const el of elements(parent)) {
      if (TRANSPARENT.has(el.local) || ['pPr', 'sdtPr', 'sdtEndPr', 'customXmlPr', 'smartTagPr'].includes(el.local)) continue;
      if (isW(el, 'r')) visitRun(el, inLink);
      else if (MAIN_NS.has(el.ns) && CONTAINERS.has(el.local)) visit(el, inLink || el.local === 'hyperlink');
      else atoms.push({ kind: 'solid', el, inLink });
    }
  };
  visit(paragraph, false);
  return atoms;
}

/** body의 자식 하나를 'text' | 'empty' | 'marker' | 'boundary'로 분류한다. */
function classify(block, styles, insideField) {
  if (TRANSPARENT.has(block.local)) return { type: 'marker', el: block };
  if (block.local === 'sectPr') return { type: 'boundary', el: block, reasons: new Set() };

  const reasons = hazards(block);
  if (insideField) reasons.add('field');
  if (!isW(block, 'p')) {
    if (isW(block, 'sdt') || isW(block, 'customXml')) reasons.add('contentControl');
    return { type: 'boundary', el: block, reasons };
  }

  const pPr = child(block, 'pPr');
  const props = paragraphProps(pPr, styles);
  const atoms = inlineAtoms(block);
  const pageOrColumnBreak = atoms.some((a) => a.kind === 'solid' && isW(a.el, 'br'));
  const displayMath = elements(block).some((el) => el.local === 'oMathPara');
  if (
    reasons.size || props.heading || props.list || props.pageBreakBefore || props.frame ||
    child(pPr, 'sectPr') || pageOrColumnBreak || displayMath
  ) {
    return { type: 'boundary', el: block, reasons };
  }
  const hasText = atoms.some((a) => a.kind === 'text' && /\S/.test(a.text));
  if (hasText) return { type: 'text', el: block, pPr, atoms };
  if (atoms.some((a) => a.kind === 'solid')) return { type: 'boundary', el: block, reasons };
  return { type: 'empty', el: block, pPr, atoms };
}

// 여러 문단에 걸친 필드(목차 등)는 문단을 합치면 깨질 수 있다.
function fieldTracker() {
  let depth = 0;
  return (block) => {
    const before = depth;
    for (const el of descendants(block)) {
      if (!isW(el, 'fldChar')) continue;
      const type = attr(el, 'fldCharType');
      if (type === 'begin') depth += 1;
      else if (type === 'end') depth -= 1;
    }
    return before !== 0 || depth !== 0;
  };
}

// ---------- 합치기 ----------

// edits는 start 순으로 정렬되어 있고 서로 겹치지 않아야 한다.
function applyEdits(src, from, to, edits) {
  let low = 0;
  let high = edits.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (edits[mid].start < from) low = mid + 1;
    else high = mid;
  }
  let out = '';
  let pos = from;
  for (let i = low; i < edits.length && edits[i].end <= to; i++) {
    out += src.slice(pos, edits[i].start) + edits[i].text;
    pos = edits[i].end;
  }
  return out + src.slice(pos, to);
}

/**
 * paragraphs(문서 순서)의 글자를 훑어, 줄바꿈이나 문단 경계를 낀 공백 덩어리를
 * 띄어쓰기 하나로 바꾼다. 반환: 원문 수정 목록과 문단 경계에 넣을 run.
 */
function joinText(src, paragraphs, prefix) {
  const q = prefix ? `${prefix}:` : '';
  const spaceText = `<${q}t xml:space="preserve"> </${q}t>`;
  const first = paragraphs.findIndex((p) => p.type === 'text');
  const last = paragraphs.findLastIndex((p) => p.type === 'text');

  const deleted = new Map(); // atom → 지울 글자 구간 목록 ([] 이면 요소 자체)
  const drop = (unit) => {
    if (!deleted.has(unit.atom)) deleted.set(unit.atom, []);
    if (unit.atom.kind === 'text') deleted.get(unit.atom).push([unit.from, unit.to]);
  };
  const breakSpaces = new Set();
  const jointRuns = new Map(); // 문단 index → 그 앞에 넣을 run
  let breaks = 0;

  // 공백 단위와 비공백 단위의 열을 만든다. 첫 글 문단 앞과 마지막 글 문단 뒤의
  // 빈 문단은 합쳐지면서 사라지므로 그 안의 공백은 바로 지운다.
  const units = [];
  paragraphs.forEach((paragraph, index) => {
    if (index > first && index <= last) units.push({ ws: true, joint: index });
    const outside = index < first || index > last;
    for (const atom of paragraph.atoms) {
      let pieces;
      if (atom.kind === 'text') {
        pieces = [...atom.text.matchAll(/\s+|\S+/g)].map((m) => ({
          atom, ws: /\s/.test(m[0]), from: m.index, to: m.index + m[0].length,
        }));
      } else {
        pieces = [{ atom, ws: atom.kind !== 'solid' }];
      }
      if (outside) pieces.filter((u) => u.ws).forEach(drop);
      else units.push(...pieces);
    }
  });

  for (let i = 0; i < units.length; ) {
    if (!units[i].ws) { i += 1; continue; }
    let j = i;
    while (j < units.length && units[j].ws) j += 1;
    const cluster = units.slice(i, j);
    const anchor = cluster.find((u) => u.joint !== undefined || u.atom.kind === 'break');
    if (anchor) {
      for (const unit of cluster) if (unit.atom) drop(unit);
      breaks += cluster.filter((u) => u.atom?.kind === 'break').length;
      const before = units[i - 1];
      const after = units[j];
      if (before && after) {
        if (anchor.atom) breakSpaces.add(anchor.atom);
        else {
          // 링크 안의 서식(밑줄 등)이 경계 띄어쓰기로 번지지 않게 한다.
          const source = [before, after].map((u) => u.atom).find((a) => !a.inLink && a.rPr);
          const rPr = source ? src.slice(source.rPr.start, source.rPr.end) : '';
          jointRuns.set(anchor.joint, `<${q}r>${rPr}${spaceText}</${q}r>`);
        }
      }
    }
    i = j;
  }

  const edits = [];
  for (const [atom, ranges] of deleted) {
    const { start, end, name } = atom.el;
    let replacement = '';
    if (breakSpaces.has(atom)) replacement = spaceText;
    else if (atom.kind === 'text') {
      let kept = '';
      let pos = 0;
      for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
        kept += atom.text.slice(pos, from);
        pos = to;
      }
      kept += atom.text.slice(pos);
      if (kept) replacement = `<${name} xml:space="preserve">${escapeText(kept)}</${name}>`;
    }
    edits.push({ start, end, text: replacement });
  }
  edits.sort((a, b) => a.start - b.start);
  return { edits, jointRuns, breaks };
}

function mergeGroup(src, items, prefix, report) {
  const paragraphs = items.filter((b) => b.type !== 'marker');
  const texts = paragraphs.filter((p) => p.type === 'text');
  if (texts.length === 0) return []; // 빈 문단만 있으면 그대로 (표 사이 구분 유지)

  const { edits, jointRuns, breaks } = joinText(src, paragraphs, prefix);
  report.breaks += breaks;
  if (paragraphs.length === 1) return edits;

  report.mergedFrom += texts.length;
  report.mergedInto += 1;
  report.removedEmpty += paragraphs.length - texts.length;

  // 문단 서식은 글이 있는 첫 문단 기준
  const base = texts[0];
  let body = src.slice(base.el.start, base.el.openEnd);
  if (base.pPr) body += src.slice(base.pPr.start, base.pPr.end);
  const start = paragraphs[0];
  const end = paragraphs.at(-1);
  const inner = items.slice(items.indexOf(start), items.indexOf(end) + 1);
  let index = 0;
  // 책갈피 시작 등은 경계 띄어쓰기 뒤에 둬서 원래 문단의 글만 감싸게 한다.
  let markers = '';
  for (const item of inner) {
    if (item.type === 'marker') {
      markers += src.slice(item.el.start, item.el.end);
      continue;
    }
    body += (jointRuns.get(index) ?? '') + markers;
    markers = '';
    const from = item.pPr ? item.pPr.end : item.el.openEnd;
    body += applyEdits(src, from, item.el.closeStart, edits);
    index += 1;
  }
  body += src.slice(base.el.closeStart, base.el.end);
  return [{ start: start.el.start, end: end.el.end, text: body }];
}

/**
 * @returns {{ xml: string, report: object }}
 */
export function convertDocumentXml(xml, stylesXml, mode) {
  if (!Object.values(MODES).includes(mode)) throw new RangeError(`알 수 없는 모드: ${mode}`);
  const root = parseXml(xml);
  const body = isW(root, 'document') ? child(root, 'body') : undefined;
  if (!body) throw new DocxError('Word 문서 본문을 찾을 수 없습니다.');
  const styles = readStyles(stylesXml);

  const report = {
    paragraphs: 0, emptyParagraphs: 0, mergedFrom: 0, mergedInto: 0,
    removedEmpty: 0, breaks: 0, preserved: {},
  };
  const inField = fieldTracker();
  const blocks = elements(body).map((el) => classify(el, styles, inField(el)));
  for (const block of blocks) {
    if (block.type === 'text') report.paragraphs += 1;
    if (block.type === 'empty') report.emptyParagraphs += 1;
    for (const reason of block.reasons ?? []) {
      report.preserved[reason] = (report.preserved[reason] ?? 0) + 1;
    }
  }

  const joinable = mode === MODES.PARAGRAPH ? ['text'] : ['text', 'empty'];
  const edits = [];
  let group = [];
  const flush = () => {
    // 끝에 붙은 marker는 병합 구간 밖에 남긴다.
    while (group.at(-1)?.type === 'marker') group.pop();
    if (group.length) edits.push(...mergeGroup(xml, group, root.prefix, report));
    group = [];
  };
  for (const block of blocks) {
    if (joinable.includes(block.type)) group.push(block);
    else if (block.type === 'marker') { if (group.length) group.push(block); }
    else flush();
  }
  flush();

  return { xml: applyEdits(xml, 0, xml.length, edits), report };
}

// ---------- 패키지 ----------

function decodePart(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new DocxError('지원하지 않는 문자 인코딩입니다.');
  }
}

function relationshipTarget(relsXml, typeSuffix, baseDir) {
  const rel = elements(parseXml(relsXml)).find(
    (r) => r.attrs.Type?.endsWith(typeSuffix) && r.attrs.TargetMode !== 'External',
  );
  if (!rel) return undefined;
  const target = rel.attrs.Target ?? '';
  const url = new URL(target, `file:///${baseDir}`);
  return decodeURIComponent(url.pathname.slice(1));
}

async function convertPackage(bytes, mode) {
  const entries = readZip(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const parts = new Map();
  // 모든 항목의 CRC를 확인해, 손상된 파일을 복사해 넘기지 않는다.
  for (const entry of entries) {
    const content = await extract(entry);
    if (/(\.xml|\.rels)$/i.test(entry.name)) parts.set(entry.name, content);
  }
  const text = (name) => (parts.has(name) ? decodePart(parts.get(name)) : undefined);
  const notDocx = () => new DocxError('docx 문서가 아닙니다.');

  const rootRels = text('_rels/.rels');
  if (!rootRels || !text('[Content_Types].xml')) throw notDocx();
  const main = relationshipTarget(rootRels, '/officeDocument', '');
  if (!main || !byName.has(main)) throw notDocx();
  const type = elements(parseXml(text('[Content_Types].xml'))).find((t) => t.attrs.PartName === `/${main}`);
  if (!type?.attrs.ContentType?.endsWith('wordprocessingml.document.main+xml')) throw notDocx();

  const dir = main.slice(0, main.lastIndexOf('/') + 1);
  const rels = text(`${dir}_rels/${main.slice(dir.length)}.rels`);
  const stylesName = rels && relationshipTarget(rels, '/styles', dir);

  const source = text(main);
  const { xml, report } = convertDocumentXml(source, stylesName && text(stylesName), mode);
  if (xml === source) return { bytes, report: { ...report, changed: false } };

  parseXml(xml); // 결과가 올바른 XML인지 확인
  const replaced = await replaceContent(byName.get(main), new TextEncoder().encode(xml));
  const output = writeZip(entries.map((e) => (e.name === main ? replaced : e)));
  return { bytes: output, report: { ...report, changed: true } };
}

/**
 * @param {Uint8Array} bytes 원본 docx (변경하지 않는다)
 * @param {'paragraph'|'single'} mode
 * @returns {Promise<{ bytes: Uint8Array, report: object }>}
 */
export async function convertDocx(bytes, mode) {
  // 옛 .doc와 암호가 걸린 docx는 ZIP이 아닌 OLE 형식이다.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    throw new DocxError('암호가 걸린 문서이거나 옛 .doc 형식입니다.');
  }
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new DocxError('docx 문서가 아닙니다.');
  try {
    return await convertPackage(bytes, mode);
  } catch (error) {
    if (error instanceof ZipError || error instanceof XmlError || error instanceof URIError) {
      throw new DocxError(`파일이 손상되었거나 지원하지 않는 형식입니다. (${error.message})`);
    }
    throw error;
  }
}

export const outputName = (name) => `${name.replace(/\.docx$/i, '')}_변환.docx`;
