import { Worker } from 'node:worker_threads';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import type { ThreeMfAnalysis, ThreeMfColorReplacement } from '../src/shared/types';
import { destinationStamp } from './threemf';

export type ModelJob = { file: string; root: string } & (
  | { kind: 'open' }
  | {
      kind: 'export';
      stamp: string;
      out: string;
      replacements: ThreeMfColorReplacement[];
    }
);
type WorkerAnswer = { stamp: string; analysis?: ThreeMfAnalysis; error?: string; code?: string };

export class ModelCancelled extends Error {}

// 解析和打包不占用 Electron 主线程。只有主进程能在完整校验后移动最终文件。
export class ModelJobs {
  private pending?: () => void;
  private source?: { id: string; file: string; stamp: string };
  constructor(private script: string) {}

  cancel() {
    this.pending?.();
  }
  dispose() {
    this.source = undefined;
    this.cancel();
  }

  private async run(
    command:
      Omit<Extract<ModelJob, { kind: 'open' }>, 'root'> | Omit<Extract<ModelJob, { kind: 'export' }>, 'root'>,
  ) {
    if (this.pending) throw new Error('正在处理其他模型，请稍候');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-model-'));
    try {
      return await new Promise<WorkerAnswer>((resolve, reject) => {
        const worker = new Worker(this.script, {
          workerData: { ...command, root },
          resourceLimits: { maxOldGenerationSizeMb: 768 },
        });
        let failure: Error | undefined;
        let answer: WorkerAnswer | undefined;
        const stop = (reason: Error) => {
          failure ??= reason;
          void worker.terminate();
        };
        this.pending = () => stop(new ModelCancelled('已取消模型处理'));
        const timer = setTimeout(() => stop(new Error('模型处理超时，请简化模型后重试')), 120_000);
        worker.once('message', (data: WorkerAnswer) => {
          answer = data;
        });
        worker.once('error', () => {
          failure ??= new Error('模型过于复杂或读取失败，请简化模型后重试');
        });
        worker.once('exit', (code) => {
          clearTimeout(timer);
          this.pending = undefined;
          if (failure) reject(failure);
          else if (answer?.error) reject(Object.assign(new Error(answer.error), { code: answer.code }));
          else if (!answer || code !== 0) reject(new Error('模型处理未完成，请重新打开文件'));
          else resolve(answer);
        });
      });
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  }

  async open(file: string) {
    const { analysis, stamp } = await this.run({ kind: 'open', file });
    if (!analysis) throw new Error('读取模型失败，请重新打开');
    this.source = { file, stamp, id: analysis.sourceId };
    return analysis;
  }

  private current(id: string) {
    if (!id || this.source?.id !== id) throw new Error('原模型已关闭，请重新打开后再导出');
    return this.source;
  }

  defaultPath(id: string) {
    const { dir, name } = path.parse(this.current(id).file);
    return path.join(dir, name + '_配色副本.3mf');
  }

  async save(id: string, destination: string, replacements: ThreeMfColorReplacement[]) {
    const { file, stamp } = this.current(id);
    const previous = destinationStamp(file, destination);
    const dir = fs.mkdtempSync(path.join(path.dirname(destination), '.bambuman-'));
    const out = path.join(dir, 'export.3mf');
    try {
      await this.run({ kind: 'export', file, stamp, out, replacements });
      this.current(id);
      if (previous !== destinationStamp(file, destination)) throw new Error('目标文件刚被修改，请另选文件名');
      fs.renameSync(out, destination);
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }
}
