import fs from 'node:fs';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Transform, Writable } from 'node:stream';
import { fromBufferPromise, openPromise, type Entry, type ZipFile } from 'yauzl';
import { ZipFile as Writer } from 'yazl';

const MiB = 1024 * 1024;
const MAX_TOTAL = 768 * MiB;
const MAX_ENTRIES = 8192;
const MAX_CONFIG = 16 * MiB;
const MAX_COMPRESSED = 256 * MiB;
const MAX_ENTRY = 256 * MiB;
const large = '模型超出读取上限，请在切片软件中按盘拆分后重试';
const invalid = '模型文件不完整或包含不支持的条目，请重新导出标准 3MF 文件';

export function checkModelFile(file: string) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || path.extname(file).toLowerCase() !== '.3mf' || !stat.size) throw new Error(invalid);
  if (stat.size > MAX_COMPRESSED) throw new Error(large);
  return stat;
}

// 不采用压缩包中的权限和链接。目录和同名文件在大小写不敏感的卷上也必须唯一。
async function visitEntries(zip: ZipFile, visit: (entry: Entry) => Promise<void>) {
  const names = new Set<string>();
  let total = 0;
  try {
    if (!zip.entryCount || zip.entryCount > MAX_ENTRIES) throw new Error(large);
    for await (const entry of zip.eachEntry()) {
      const key = entry.fileName.normalize('NFC').toLowerCase();
      const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
      const dir = key.endsWith('/');
      const parts = key.replace(/\/$/, '').split('/');
      if (
        !key ||
        key.length > 1024 ||
        parts.length > 32 ||
        /[\\:\u0000-\u001f]/.test(key) ||
        parts.some((part) => !part || part === '.' || part === '..') ||
        names.has(key) ||
        (kind !== 0 && kind !== (dir ? 0o040000 : 0o100000)) ||
        entry.isEncrypted() ||
        ![0, 8].includes(entry.compressionMethod)
      )
        throw new Error(invalid);
      names.add(key);
      total += entry.uncompressedSize;
      if (
        total > MAX_TOTAL ||
        entry.uncompressedSize > MAX_ENTRY ||
        (/^metadata\/.*\.config$/i.test(key) && entry.uncompressedSize > MAX_CONFIG) ||
        ((key === '_rels/.rels' || key === '[content_types].xml') && entry.uncompressedSize > 2 * MiB)
      )
        throw new Error(large);
      if (!dir) await visit(entry);
    }
  } finally {
    zip.close();
  }
}

async function readEntry(zip: ZipFile, entry: Entry, output: Writable) {
  let bytes = 0,
    crc = 0;
  const verify = new Transform({
    transform(chunk, _encoding, cb) {
      bytes += chunk.length;
      if (bytes > entry.uncompressedSize) {
        cb(new Error(large));
        return;
      }
      crc = crc32(chunk, crc);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(await zip.openReadStreamPromise(entry), verify, output);
    if (bytes !== entry.uncompressedSize || crc !== entry.crc32 >>> 0) throw new Error(invalid);
  } finally {
    output.destroy();
  }
}

export async function extractModel(file: string, dir: string, all = false) {
  checkModelFile(file);
  const zip = await openPromise(file, { autoClose: false, strictFileNames: true });
  await visitEntries(zip, async (entry) => {
    if (
      !all &&
      !/^(?:.+\.model|_rels\/\.rels|\[content_types\]\.xml|metadata\/(slice_info|project_settings|model_settings)\.config)$/i.test(
        entry.fileName,
      )
    )
      return;
    const full = path.join(dir, entry.fileName);
    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
    await readEntry(zip, entry, fs.createWriteStream(full, { flags: 'wx', mode: 0o600 }));
  });
}

// 打印机上传的文件只读取指定的切片数据，不写到公共临时目录。
export async function readSliceConfig(buf: Buffer) {
  if (buf.length > MAX_COMPRESSED) throw new Error(large);
  const zip = await fromBufferPromise(buf, { strictFileNames: true });
  const chunks: Buffer[] = [];
  await visitEntries(zip, async (entry) => {
    if (entry.fileName.toLowerCase() !== 'metadata/slice_info.config') return;
    await readEntry(
      zip,
      entry,
      new Writable({
        write(chunk, _encoding, cb) {
          chunks.push(chunk);
          cb();
        },
      }),
    );
  });
  return Buffer.concat(chunks).toString('utf8') || null;
}

export async function writeAndVerifyModel(dir: string, files: string[], out: string) {
  const archive = new Writer();
  const names = new Set<string>();
  const stream = fs.createWriteStream(out, { mode: 0o600, flags: 'wx' });
  archive.on('error', (err: Error) => stream.destroy(err));
  const written = pipeline(archive.outputStream, stream);
  try {
    for (const file of files) {
      const rel = path.relative(dir, file).split(path.sep).join('/');
      names.add(rel);
      archive.addFile(file, rel, { mode: 0o100600 });
    }
    archive.end();
    await written;
  } finally {
    stream.destroy();
    await written.catch(() => {});
  }
  checkModelFile(out);
  const zip = await openPromise(out, { autoClose: false, strictFileNames: true });
  await visitEntries(zip, async (entry) => {
    if (
      !names.delete(entry.fileName) ||
      fs.statSync(path.join(dir, entry.fileName)).size !== entry.uncompressedSize
    )
      throw new Error(invalid);
    await readEntry(
      zip,
      entry,
      new Writable({
        write(_chunk, _enc, cb) {
          cb();
        },
      }),
    );
  });
  if (names.size) throw new Error(invalid);
  const fd = fs.openSync(out, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
