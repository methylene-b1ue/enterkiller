import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert, MODES } from '../convert.js';

const { PARAGRAPH, SINGLE } = MODES;
const para = (s) => convert(s, PARAGRAPH).text;
const single = (s) => convert(s, SINGLE).text;

const BREAKS = {
  CRLF: '\r\n',
  CR: '\r',
  LF: '\n',
  'U+2028': '\u2028',
  'U+2029': '\u2029',
  '수직 탭': '\v',
  '폼 피드': '\f',
};

for (const [name, br] of Object.entries(BREAKS)) {
  test(`${name}: 한 번은 띄어쓰기, 두 번은 문단 경계`, () => {
    assert.equal(para(`가${br}나`), '가 나');
    assert.equal(single(`가${br}나`), '가 나');
    assert.equal(para(`가${br}${br}나`), '가\n\n나');
    assert.equal(single(`가${br}${br}나`), '가 나');
  });
}

const SPACES = { 공백: ' ', 탭: '\t', NBSP: '\u00a0', '전각 공백': '\u3000' };

for (const [name, sp] of Object.entries(SPACES)) {
  test(`${name}: 줄바꿈 앞뒤에서는 합쳐지고, 줄 안쪽에서는 유지`, () => {
    assert.equal(single(`가${sp}${sp}\n${sp}${sp}나`), '가 나');
    assert.equal(single(`가${sp}${sp}나\n다`), `가${sp}${sp}나 다`);
  });

  test(`${name}만 있는 줄은 빈 줄`, () => {
    assert.equal(para(`가\n${sp}${sp}\n나`), '가\n\n나');
  });
}

for (const count of [1, 2, 3]) {
  for (const [name, br] of Object.entries({ LF: '\n', CRLF: '\r\n', CR: '\r' })) {
    test(`${name}: 빈 줄 ${count}개 유지`, () => {
      const input = `가${br.repeat(count + 1)}나`;
      assert.equal(para(input), `가${'\n'.repeat(count + 1)}나`);
      assert.equal(single(input), '가 나');
    });
  }
}

test('공백만 있는 줄도 빈 줄로 세고, 결과에서는 완전히 빈 줄', () => {
  assert.equal(para('가  \r\n \t\r\n\u00a0\r\n\u3000\r\n  나'), '가\n\n\n\n나');
});

test('문단 사이마다 빈 줄 개수가 달라도 각각 유지, 문단 안은 잇기', () => {
  const input = '\n\n가\n나\n\n\n다\n\n라\n마\n\n\n\n바\n\n\n';
  assert.equal(para(input), '가 나\n\n\n다\n\n라 마\n\n\n\n바');
  assert.equal(single(input), '가 나 다 라 마 바');
});

test('전체 앞뒤의 공백과 빈 줄 제거', () => {
  assert.equal(para('\n \u3000\n  가\n나  \n\n\n'), '가 나');
  assert.equal(single('\u00a0\t가  '), '가');
});

test('여러 문단: 문단 안만 잇기', () => {
  const input = '첫 문장.\r\n둘째 문장.\r\n\r\n셋째 문장.\r\n넷째 문장.';
  assert.equal(para(input), '첫 문장. 둘째 문장.\n\n셋째 문장. 넷째 문장.');
  assert.equal(single(input), '첫 문장. 둘째 문장. 셋째 문장. 넷째 문장.');
});

test('섞인 줄바꿈 문자 (LF+CR은 두 번의 줄바꿈)', () => {
  assert.equal(para('가\n\r나'), '가\n\n나');
  assert.equal(para('가\u2028나\v다\f라'), '가 나 다 라');
});

test('paragraphCount: 앞뒤 빈 줄은 문단 경계가 아님', () => {
  assert.equal(convert('\n\n가\n나\n\n', PARAGRAPH).paragraphCount, 1);
  assert.equal(convert('가\n\n나', PARAGRAPH).paragraphCount, 2);
  assert.equal(convert('가\n\n나', SINGLE).paragraphCount, 2);
});

test('빈 입력과 공백뿐인 입력', () => {
  for (const input of ['', '   ', '\n\r\n\u3000\t']) {
    assert.deepEqual(convert(input, PARAGRAPH), { text: '', paragraphCount: 0 });
    assert.deepEqual(convert(input, SINGLE), { text: '', paragraphCount: 0 });
  }
});

test('한 번 더 변환해도 결과가 같음', () => {
  const input = ' 가  나\n다\n \n\n라\t마 \r\n바 ';
  assert.equal(para(para(input)), para(input));
  assert.equal(single(single(input)), single(input));
});

test('긴 입력과 긴 공백 구간도 빠르게 처리', () => {
  const input = `가${' '.repeat(200_000)}나\n`.repeat(5);
  const start = performance.now();
  convert(input, SINGLE);
  assert.ok(performance.now() - start < 1000);
});

test('알 수 없는 모드는 오류', () => {
  assert.throws(() => convert('가', 'x'), RangeError);
});
