// sw.js의 VERSION을 캐시 대상 파일 내용의 해시로 갱신한다: npm run stamp
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);

export async function readServiceWorker() {
  const source = await readFile(new URL('sw.js', root), 'utf8');
  const list = /const ASSETS = \[([\s\S]*?)\];/.exec(source)[1];
  const assets = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const version = /const VERSION = '([^']*)';/.exec(source)[1];
  return { source, assets, version };
}

export async function assetHash(assets) {
  const hash = createHash('sha256');
  for (const path of assets) {
    const file = path === './' ? 'index.html' : path.slice(2);
    hash.update(`${path}\0`).update(await readFile(new URL(file, root))).update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { source, assets } = await readServiceWorker();
  const version = await assetHash(assets);
  await writeFile(new URL('sw.js', root), source.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`));
  console.log(`sw.js VERSION = ${version}`);
}
