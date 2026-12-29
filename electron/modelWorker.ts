import { parentPort, workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parseThreeMfFile, exportRemappedThreeMf } from './threemf';
import { checkModelFile } from './modelArchive';
import type { ModelJob } from './modelJobs';

async function digest(file: string) {
  checkModelFile(file);
  const hash = createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}

async function run(job: ModelJob) {
  const changed = '原模型在打开后有过改动，请重新打开再导出';
  const stamp = await digest(job.file);
  if (job.kind === 'open') {
    const analysis = await parseThreeMfFile(job.file, job.root);
    if (stamp !== (await digest(job.file))) throw new Error(changed);
    return { analysis, stamp };
  }
  if (stamp !== job.stamp) throw new Error(changed);
  await exportRemappedThreeMf(job.file, job.out, job.replacements, job.root);
  if (stamp !== (await digest(job.file))) throw new Error(changed);
  return { stamp };
}

run(workerData).then(
  (data) => parentPort!.postMessage(data),
  (err) =>
    parentPort!.postMessage({ error: err instanceof Error ? err.message : '模型处理失败', code: err?.code }),
);
