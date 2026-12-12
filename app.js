// 화면 동작. 변환 규칙은 convert.js에만 둔다.
import { convert, MODES } from './convert.js';
import { convertDocx, DocxError, outputName } from './docx.js';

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

// ---------- docx 파일 ----------

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const PRESERVED_LABELS = {
  footnote: '각주·미주가 있는 문단',
  tracked: '변경 내용 추적이 있는 부분',
  textbox: '텍스트 상자가 있는 부분',
  floating: '떠 있는 그림·도형이 있는 부분',
  field: '여러 문단에 걸친 필드(목차 등)',
  contentControl: '콘텐츠 컨트롤',
};

const fileInput = $('file');
const fileNotice = $('file-notice');
const saveLink = $('save');
// 변환 중에 파일이나 모드가 바뀌면 늦게 도착한 결과를 버리기 위한 번호
let generation = 0;
let converted = null; // 저장할 결과 File

// 홈 화면에서 연 앱은 iOS에서 내려받기 화면에 갇힐 수 있어 공유 창으로 저장한다.
const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function resetFileResult() {
  generation += 1;
  converted = null;
  if (saveLink.href) URL.revokeObjectURL(saveLink.href);
  saveLink.removeAttribute('href');
  saveLink.hidden = true;
  fileNotice.textContent = '';
}

function describe(report, mode) {
  const lines = [];
  if (!report.changed) lines.push('합칠 문단이 없어 내용은 원본과 같습니다.');
  else {
    lines.push('변환했습니다. 저장을 누르세요.');
    if (report.mergedInto > 0) {
      lines.push(`본문 문단 ${report.mergedFrom}개를 ${report.mergedInto}개로 합쳤습니다.`);
    }
    if (report.breaks > 0) lines.push(`수동 줄바꿈 ${report.breaks}개를 이었습니다.`);
  }
  if (mode === MODES.PARAGRAPH && report.mergedInto > 0 && report.emptyParagraphs === 0) {
    lines.push('빈 문단이 없어, 이어진 본문 문단은 모두 하나로 합쳤습니다.');
  }
  const preserved = Object.entries(report.preserved)
    .map(([key, count]) => `${PRESERVED_LABELS[key] ?? key} ${count}곳`);
  if (preserved.length) lines.push(`그대로 둔 부분: ${preserved.join(', ')}`);
  return lines.join('\n');
}

$('convert-file').addEventListener('click', async () => {
  resetFileResult();
  const run = generation;
  const say = (message) => {
    fileNotice.textContent = message;
  };

  const file = fileInput.files[0];
  const mode = selectedMode();
  if (!file) return say('docx 파일을 먼저 고르세요.');
  if (!mode) return say('모드를 먼저 고르세요. (화면 위쪽)');
  if (!/\.docx$/i.test(file.name)) return say('오류: .docx 파일만 변환할 수 있습니다.');
  if (file.size > MAX_FILE_SIZE) return say('오류: 50MB보다 큰 파일은 지원하지 않습니다.');
  if (!('DecompressionStream' in window)) {
    return say('오류: 이 브라우저는 지원하지 않습니다. iPadOS나 Safari를 업데이트하세요.');
  }

  say('변환 중…');
  try {
    const source = new Uint8Array(await file.arrayBuffer());
    const { bytes, report } = await convertDocx(source, mode);
    if (run !== generation) return;
    converted = new File([bytes], outputName(file.name), { type: DOCX_TYPE });
    saveLink.href = URL.createObjectURL(converted);
    saveLink.download = converted.name;
    saveLink.hidden = false;
    say(describe(report, mode));
  } catch (error) {
    if (run !== generation) return;
    if (!(error instanceof DocxError)) console.error(error);
    say(`오류: ${error instanceof DocxError ? error.message : '파일을 변환하지 못했습니다.'}`);
  }
});

saveLink.addEventListener('click', async (event) => {
  if (!isStandalone() || !converted) return; // 브라우저에서는 링크의 내려받기를 그대로 쓴다.
  event.preventDefault();
  const data = { files: [converted] };
  if (!navigator.canShare?.(data)) {
    fileNotice.textContent = '홈 화면 앱에서는 저장할 수 없습니다. Safari에서 열어 저장하세요.';
    return;
  }
  try {
    await navigator.share(data);
  } catch (error) {
    if (error.name === 'AbortError') return; // 사용자가 공유 창을 닫음
    console.error(error);
    fileNotice.textContent = '저장하지 못했습니다. Safari에서 열어 저장하세요.';
  }
});

$('clear').addEventListener('click', () => {
  input.value = '';
  fileInput.value = '';
  for (const radio of modeInputs) radio.checked = false;
  resetResult();
  resetFileResult();
});

input.addEventListener('input', resetResult);
fileInput.addEventListener('change', resetFileResult);
for (const radio of modeInputs) {
  radio.addEventListener('change', () => {
    resetResult();
    resetFileResult();
  });
}

// ---------- 오프라인 ----------

navigator.serviceWorker
  ?.register('./sw.js', { updateViaCache: 'none' })
  .catch((error) => console.error(error));
