import fs from 'node:fs';

const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_RDWR } = fs.constants;

// Open first and inspect that exact descriptor. A later path replacement cannot select another file.
// Read at explicit offsets so the same descriptor can also rewrite a file inside the private model workspace.
function boundedText(fd: number, limit: number, invalid: string) {
  const before = fs.fstatSync(fd);
  if (!before.isFile() || before.size > limit) throw new Error(invalid);
  const bytes = Buffer.alloc(before.size);
  let read = 0;
  while (read < bytes.length) {
    const n = fs.readSync(fd, bytes, read, bytes.length - read, read);
    if (!n) throw new Error(invalid);
    read += n;
  }
  const after = fs.fstatSync(fd);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
    throw new Error('文件在读取时发生变化，请重新选择');
  return { text: bytes.toString('utf8'), mode: before.mode };
}

export function readTextRecord(file: string, limit: number, invalid: string) {
  const fd = fs.openSync(file, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
  try {
    return boundedText(fd, limit, invalid);
  } finally {
    fs.closeSync(fd);
  }
}

// Used only for an extracted optional part in an isolated, disposable model directory.
export function editOptionalPart(file: string, limit: number, edit: (xml: string) => string) {
  let fd: number;
  try {
    fd = fs.openSync(file, O_RDWR | O_NONBLOCK | O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const invalid = '模型配置无效，请重新导出工程';
    if (fs.fstatSync(fd).nlink !== 1) throw new Error(invalid);
    const { text } = boundedText(fd, limit, invalid);
    const next = edit(text);
    if (text === next) return;
    if (Buffer.byteLength(next) > limit) throw new Error(invalid);
    fs.ftruncateSync(fd, 0);
    fs.writeFileSync(fd, next, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}
