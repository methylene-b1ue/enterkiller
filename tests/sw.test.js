import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assetHash, readServiceWorker } from '../tools/stamp.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('sw.js VERSION이 파일 내용과 일치 (다르면 npm run stamp)', async () => {
  const { assets, version } = await readServiceWorker();
  assert.equal(version, await assetHash(assets));
});

test('화면이 참조하는 파일은 모두 오프라인 저장 대상', async () => {
  const { assets } = await readServiceWorker();
  const referenced = new Set();
  for (const m of (await read('index.html')).matchAll(/(?:src|href)="(\.\/[^"]+)"/g)) referenced.add(m[1]);
  for (const m of JSON.parse(await read('manifest.webmanifest')).icons) referenced.add(m.src);
  for (const file of assets.filter((a) => a.endsWith('.js'))) {
    for (const m of (await read(file.slice(2))).matchAll(/from '(\.\/[^']+)'/g)) referenced.add(m[1]);
  }
  for (const path of referenced) assert.ok(assets.includes(path), path);
});
