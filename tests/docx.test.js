import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { convertDocx, convertDocumentXml, DocxError, outputName } from '../docx.js';
import { readZip, extract, replaceContent, writeZip } from '../zip.js';
import { parseXml, XmlError } from '../xml.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const doc = (body) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wp="urn:wp" xmlns:mc="urn:mc"><w:body>${body}<w:sectPr/></w:body></w:document>`;
const t = (text) => `<w:t xml:space="preserve">${text}</w:t>`;
const r = (text, rPr = '') => `<w:r>${rPr && `<w:rPr>${rPr}</w:rPr>`}${t(text)}</w:r>`;
const p = (content = '', pPr = '') => `<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}${content}</w:p>`;
const P = (text) => p(r(text));
const br = '<w:r><w:br/></w:r>';
const E = p();

// 결과를 문단 글자의 배열로 요약한다 (탭 → \t, 남은 줄바꿈 → \n).
function lines(xml) {
  const out = [];
  const walk = (el, sink) => {
    if (el.name === undefined) return;
    if (el.local === 'p') {
      const buffer = [];
      el.children.forEach((c) => walk(c, buffer));
      out.push(buffer.join(''));
      return;
    }
    if (el.local === 't') sink?.push(el.children.map((c) => c.text).join(''));
    else if (el.local === 'br') sink?.push('\n');
    else if (el.local === 'tab' && sink) sink.push('\t');
    else if (el.local !== 'pPr' && el.local !== 'rPr') el.children.forEach((c) => walk(c, sink));
  };
  walk(parseXml(xml));
  return out;
}

const run = (body, mode, styles) => {
  const result = convertDocumentXml(doc(body), styles, mode);
  return { ...result, lines: lines(result.xml) };
};
const PARA = 'paragraph';
const ONE = 'single';

test('문단 유지: 연속 문단은 합치고 빈 문단 개수는 유지', () => {
  for (const count of [1, 2, 3]) {
    const body = P('가') + P('나') + E.repeat(count) + P('다') + P('라');
    assert.deepEqual(run(body, PARA).lines, ['가 나', ...Array(count).fill(''), '다 라']);
  }
});

test('한 덩어리: 빈 문단까지 모두 합침', () => {
  const body = E + P('가') + E + E + P('나') + P('다') + E;
  assert.deepEqual(run(body, ONE).lines, ['가 나 다']);
});

test('경계의 공백·탭은 하나로, 줄 안쪽과 첫 들여쓰기는 유지', () => {
  const body = P('  가  나 \u00a0') + p('<w:r><w:tab/>' + t('\u3000다  ') + '</w:r>') + P('  라  ');
  assert.deepEqual(run(body, PARA).lines, ['  가  나 다 라  ']);
});

test('공백만 있는 문단은 빈 문단', () => {
  assert.deepEqual(run(P('가') + P(' \u3000') + P('나'), PARA).lines, ['가', ' \u3000', '나']);
});

test('수동 줄바꿈은 띄어쓰기 하나, 양 끝의 것은 제거', () => {
  const body = p(br + r('가 ') + br + br + r(' 나') + '<w:r><w:cr/>' + t('다') + '</w:r>' + br);
  const result = run(body, PARA);
  assert.deepEqual(result.lines, ['가 나 다']);
  assert.equal(result.report.breaks, 5);
});

test('서식 유지, 문단 서식은 첫 문단 기준, 링크 밖의 띄어쓰기', () => {
  const body =
    p(`<w:hyperlink>${r('링크', '<w:u w:val="single"/>')}</w:hyperlink>`, '<w:jc w:val="center"/>') +
    p(r('굵게', '<w:b/>'), '<w:jc w:val="right"/>');
  const { xml, lines: got } = run(body, PARA);
  assert.deepEqual(got, ['링크 굵게']);
  assert.ok(xml.includes('<w:jc w:val="center"/>'));
  assert.ok(!xml.includes('<w:jc w:val="right"/>'));
  assert.ok(xml.includes(`</w:hyperlink><w:r><w:rPr><w:b/></w:rPr>${t(' ')}</w:r>`));
  assert.ok(xml.includes(r('굵게', '<w:b/>')));
});

const boundaries = {
  '제목(outlineLvl)': p(r('X'), '<w:outlineLvl w:val="0"/>'),
  '제목(styleId)': p(r('X'), '<w:pStyle w:val="Heading2"/>'),
  목록: p(r('X'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
  표: `<w:tbl><w:tr><w:tc>${p(r('X') + br + r('Y'))}</w:tc></w:tr></w:tbl>`,
  '페이지 나누기': p('<w:r><w:br w:type="page"/></w:r>'),
  '단 나누기': p(r('X') + '<w:r><w:br w:type="column"/></w:r>'),
  '구역 나누기': p(r('X'), '<w:sectPr/>'),
  '앞에서 페이지 나눔': p(r('X'), '<w:pageBreakBefore/>'),
  '이미지만': p('<w:r><w:drawing><wp:inline/></w:drawing></w:r>'),
  '별도 줄 수식': p('<m:oMathPara/>'),
};
for (const [name, block] of Object.entries(boundaries)) {
  test(`경계: ${name}`, () => {
    for (const mode of [PARA, ONE]) {
      const { xml } = run(P('가') + P('나') + block + P('다') + P('라'), mode);
      assert.ok(xml.includes(block), '경계 블록은 원문 그대로');
      const got = lines(xml);
      assert.ok(got.includes('가 나') && got.includes('다 라'));
    }
  });
}

test('꺼진 토글과 numId 0은 경계가 아님', () => {
  const off = '<w:pageBreakBefore w:val="0"/><w:numPr><w:numId w:val="0"/></w:numPr>';
  assert.deepEqual(run(P('가') + p(r('나'), off), PARA).lines, ['가 나']);
});

test('스타일 상속으로 정의된 제목과 목록', () => {
  const styles = `<w:styles xmlns:w="${W}">
    <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style>
    <w:style w:type="paragraph" w:styleId="base"><w:name w:val="b"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="mine"><w:name w:val="m"/><w:basedOn w:val="base"/></w:style></w:styles>`;
  for (const id of ['1', 'mine']) {
    const body = P('가') + p(r('나'), `<w:pStyle w:val="${id}"/>`) + P('다');
    assert.deepEqual(run(body, ONE, styles).lines, ['가', '나', '다']);
  }
});

const hazardCases = {
  footnote: p(r('X') + '<w:r><w:footnoteReference w:id="1"/></w:r>'),
  tracked: p(r('X') + `<w:ins w:id="1">${r('Y')}</w:ins>`),
  textbox: p(r('X') + '<w:r><w:pict><w:txbxContent>' + P('Z') + '</w:txbxContent></w:pict></w:r>'),
  floating: p(r('X') + '<w:r><w:drawing><wp:anchor/></w:drawing></w:r>'),
  field: p('<w:r><w:fldChar w:fldCharType="begin"/></w:r>' + r('X')),
};
for (const [reason, block] of Object.entries(hazardCases)) {
  test(`보존하고 알림: ${reason}`, () => {
    const tail = reason === 'field' ? p('<w:r><w:fldChar w:fldCharType="end"/></w:r>') : '';
    const { xml, report } = run(P('가') + P('나') + block + tail, ONE);
    assert.ok(xml.includes(block + tail));
    assert.ok(report.preserved[reason] >= 1);
    assert.ok(lines(xml).includes('가 나'));
  });
}

test('표 사이의 빈 문단은 남긴다 (표가 붙지 않도록)', () => {
  const table = `<w:tbl><w:tr><w:tc>${P('X')}</w:tc></w:tr></w:tbl>`;
  const { xml, report } = run(table + E + table, ONE);
  assert.equal(xml, doc(table + E + table));
  assert.equal(report.mergedInto, 0);
});

test('문단 사이의 책갈피는 합친 문단 안에 남음', () => {
  const body = P('가') + '<w:bookmarkStart w:id="0" w:name="b"/>' + P('나') + '<w:bookmarkEnd w:id="0"/>';
  const { xml } = run(body, PARA);
  assert.ok(xml.includes(`<w:bookmarkStart w:id="0" w:name="b"/>${r('나')}`));
  assert.ok(xml.includes('</w:p><w:bookmarkEnd w:id="0"/>'));
});

test('특수 문자는 올바르게 이스케이프', () => {
  assert.deepEqual(run(P('A &amp; &lt;B&gt; ') + P('끝'), PARA).lines, ['A & <B> 끝']);
  assert.ok(run(P('A &amp; ') + P('끝'), PARA).xml.includes('A &amp;'));
});

test('XML 파서는 손상된 입력을 거부', () => {
  for (const bad of ['<a><b></a></b>', '<a', '<a x="1></a>', '<a>&zz;</a>', '<a/><b/>', '<!DOCTYPE a><a/>']) {
    assert.throws(() => parseXml(bad), XmlError, bad);
  }
});

// ---------- 실제 파일 ----------

const fixture = async (name) => new Uint8Array(await readFile(new URL(`./fixtures/${name}`, import.meta.url)));
const contents = async (bytes) => {
  const map = new Map();
  for (const entry of readZip(bytes)) map.set(entry.name, { entry, data: await extract(entry) });
  return map;
};
const bodyLines = async (bytes) =>
  lines(new TextDecoder().decode((await contents(bytes)).get('word/document.xml').data));

for (const name of ['sample-docxjs.docx', 'sample-libreoffice.docx']) {
  for (const mode of [PARA, ONE]) {
    test(`${name} (${mode}): 결과가 다시 열리고 다른 파트는 동일`, async () => {
      const source = await fixture(name);
      const original = source.slice();
      const { bytes, report } = await convertDocx(source, mode);
      assert.deepEqual(source, original, '원본 바이트 불변');
      assert.equal(report.changed, true);
      assert.equal(report.preserved.footnote, 1);

      const before = await contents(source);
      const after = await contents(bytes);
      assert.deepEqual([...after.keys()], [...before.keys()]);
      for (const [part, { entry, data }] of after) {
        if (/\.(xml|rels)$/.test(part)) parseXml(new TextDecoder().decode(data));
        if (part !== 'word/document.xml') assert.deepEqual(entry.data, before.get(part).entry.data, part);
      }

      const got = await bodyLines(bytes);
      const joined = '첫 문장이 굵게 끝나지 않고 다음 줄로, 링크 색 글자 수동 줄바꿈';
      const head = mode === PARA
        ? [joined, '', '', '둘째 문단 첫 줄 둘째 문단 둘째 줄']
        : [`${joined} 둘째 문단 첫 줄 둘째 문단 둘째 줄`];
      assert.deepEqual(got.slice(0, head.length + 1), ['제목', ...head]);
      for (const kept of ['목록 하나', '목록 둘', '표 첫 줄', '표 둘째 줄', '표 뒤 첫 줄 표 뒤 둘째 줄']) {
        assert.ok(got.includes(kept), kept);
      }

      const again = await convertDocx(bytes, mode);
      assert.deepEqual(await bodyLines(again.bytes), got, '다시 변환해도 동일');
    });
  }
}

test('docx가 아니거나 손상된 파일은 DocxError', async () => {
  const good = await fixture('sample-docxjs.docx');
  const flipped = good.slice();
  const target = readZip(flipped).find((e) => e.name === 'word/document.xml');
  target.data[10] ^= 0xff;
  const entries = readZip(good);
  const badXml = writeZip(await Promise.all(entries.map((e) =>
    e.name === 'word/document.xml' ? replaceContent(e, new TextEncoder().encode('<w:document>')) : e)));
  const plainZip = writeZip(entries.filter((e) => e.name === 'word/styles.xml'));
  const cases = {
    빈파일: new Uint8Array(),
    텍스트: new TextEncoder().encode('hello'),
    '옛 doc': Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0),
    잘림: good.slice(0, good.length / 2),
    '압축 데이터 손상': flipped,
    'XML 손상': badXml,
    '일반 zip': plainZip,
  };
  for (const [name, bytes] of Object.entries(cases)) {
    await assert.rejects(convertDocx(bytes, PARA), DocxError, name);
  }
});

test('저장 파일명', () => {
  assert.equal(outputName('보고서.docx'), '보고서_변환.docx');
  assert.equal(outputName('a.b.DOCX'), 'a.b_변환.docx');
});

test('긴 문서도 빠르게 처리', () => {
  const body = p(r('가 ') + br + r('나')).repeat(5000);
  const start = performance.now();
  const { report } = convertDocumentXml(doc(body), undefined, ONE);
  assert.equal(report.breaks, 5000);
  assert.ok(performance.now() - start < 3000);
});
