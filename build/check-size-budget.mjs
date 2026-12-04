import {readdir, readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';

const KiB = 1024;
const limits = {
 package: 16 * 1024 * KiB,
 hostClient: 185 * KiB,
 editorChunk: 768 * KiB,
};

const [archive, ...extra] = process.argv.slice(2);
if (!archive?.endsWith('.tgz') || extra.length) throw Error('Pass one installable .tgz produced by pnpm pack');

const assets = fileURLToPath(new URL('../lib/editor/assets/', import.meta.url));
const chunks = (await readdir(assets, {recursive:true})).filter(path => path.endsWith('.js'));
if (!chunks.length) throw Error('No editor JavaScript found. Run pnpm run bundle first.');

let largest = {path:'', bytes:0};
for (const path of chunks) {
 const bytes = gzipSync(await readFile(join(assets,path))).length;
 if (bytes > largest.bytes) largest = {path, bytes};
}
const client = new URL('../lib/client.js', import.meta.url);
const checks = [
 {label:archive, bytes:(await stat(archive)).size, max:limits.package},
 {label:'lib/client.js (raw)', bytes:(await stat(client)).size, max:limits.hostClient},
 {label:join('lib/editor/assets', largest.path) + ' (gzip)', bytes:largest.bytes, max:limits.editorChunk},
];
for (const {label, bytes, max} of checks) {
 console.log(`${label}: ${(bytes / KiB).toFixed(1)} / ${(max / KiB).toFixed(1)} KiB`);
 if (bytes > max) {
  console.error(`Size budget exceeded by ${bytes - max} bytes`);
  process.exitCode = 1;
 }
}
