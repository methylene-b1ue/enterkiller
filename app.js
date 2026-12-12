// 화면 동작. 변환 규칙은 convert.js에만 둔다.
import { convert, MODES } from './convert.js';

const $ = (id) => document.getElementById(id);
const input = $('input');
const output = $('output');
const notice = $('notice');
const copyButton = $('copy');
const modeInputs = document.querySelectorAll('input[name="mode"]');

const selectedMode = () =>
  document.querySelector('input[name="mode"]:checked')?.value;

const showNotice = (message) => {
  notice.textContent = message;
};

// 입력이나 모드가 바뀌면 이전 결과를 지워, 옛 결과를 복사하는 일을 막는다.
function resetResult() {
  output.value = '';
  copyButton.disabled = true;
  showNotice('');
}

$('convert').addEventListener('click', () => {
  resetResult();

  const mode = selectedMode();
  if (!mode) {
    showNotice('모드를 먼저 고르세요.');
    return;
  }

  const { text, paragraphCount } = convert(input.value, mode);
  if (paragraphCount === 0) {
    showNotice('변환할 글이 없습니다.');
    return;
  }

  output.value = text;
  copyButton.disabled = false;
  showNotice(
    mode === MODES.PARAGRAPH && paragraphCount === 1
      ? '문단을 나눌 빈 줄이 없어 전체를 한 문단으로 이었습니다.'
      : '변환했습니다.',
  );
});

// Clipboard API를 쓸 수 없는 환경을 위한 대체 경로
function copyBySelection() {
  output.focus();
  output.setSelectionRange(0, output.value.length);
  return document.execCommand('copy');
}

copyButton.addEventListener('click', async () => {
  const text = output.value;
  let copied = false;
  try {
    // Safari는 사용자 탭 직후에만 허용하므로 앞에 다른 await를 두지 않는다.
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    copied = copyBySelection();
  }
  // 기다리는 동안 결과가 바뀌었으면 알림을 덮어쓰지 않는다.
  if (output.value !== text) return;
  showNotice(
    copied ? '복사했습니다.' : '복사하지 못했습니다. 결과를 길게 눌러 직접 복사하세요.',
  );
});

$('clear').addEventListener('click', () => {
  input.value = '';
  for (const radio of modeInputs) radio.checked = false;
  resetResult();
});

input.addEventListener('input', resetResult);
for (const radio of modeInputs) radio.addEventListener('change', resetResult);
