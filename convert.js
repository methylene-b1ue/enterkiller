// 줄바꿈 잇기 변환 로직. DOM에 의존하지 않는 순수 함수만 둔다.

export const MODES = Object.freeze({
  PARAGRAPH: 'paragraph', // 빈 줄을 문단 경계로 보고, 빈 줄 개수를 유지
  SINGLE: 'single', // 모든 줄바꿈을 잇기
});

// CRLF를 먼저 매칭해야 줄바꿈 두 번(=빈 줄)으로 세지 않는다.
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029\v\f]/;

/**
 * 모든 줄의 앞뒤는 줄바꿈이거나 글의 시작/끝이다. 따라서 줄마다 trim한 뒤
 * 띄어쓰기 하나로 이으면 "줄바꿈 주변 공백 합치기"와 "전체 앞뒤 공백 제거"가
 * 함께 처리되고, 줄 안쪽 공백은 그대로 남는다.
 * (trim은 탭, NBSP, 전각 공백 등 유니코드 공백을 모두 제거한다.)
 *
 * @param {string} input
 * @param {'paragraph'|'single'} mode
 * @returns {{ text: string, paragraphCount: number }}
 *   paragraphCount는 빈 줄로 구분된 문단 수 (모드와 무관, 내용이 없으면 0)
 */
export function convert(input, mode) {
  if (!Object.values(MODES).includes(mode)) {
    throw new RangeError(`알 수 없는 모드: ${mode}`);
  }

  const paragraphs = [];
  // gaps[i]: paragraphs[i]와 paragraphs[i + 1] 사이에 있던 빈 줄 수
  const gaps = [];
  let current = [];
  let blankLines = 0;
  const flush = () => {
    if (current.length > 0) paragraphs.push(current.join(' '));
    current = [];
  };

  for (const rawLine of input.split(LINE_BREAK)) {
    const line = rawLine.trim();
    if (line === '') {
      flush();
      blankLines += 1;
      continue;
    }
    // 첫 문단 앞의 빈 줄은 gaps에 넣지 않고, 마지막 문단 뒤의 것은 기록되지 않는다.
    if (blankLines > 0 && paragraphs.length > 0) gaps.push(blankLines);
    blankLines = 0;
    current.push(line);
  }
  flush();

  // 빈 줄 n개는 줄바꿈 n + 1개다.
  const text =
    mode === MODES.PARAGRAPH
      ? paragraphs
          .map((p, i) => (i === 0 ? p : '\n'.repeat(gaps[i - 1] + 1) + p))
          .join('')
      : paragraphs.join(' ');

  return {
    text,
    paragraphCount: paragraphs.length,
  };
}
