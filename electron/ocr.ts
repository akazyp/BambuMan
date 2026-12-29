import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { userGuide } from '../src/shared/guidance';
import type { OcrLine } from '../src/shared/types';
import { logError } from './log';

const execFileAsync = promisify(execFile);

export interface OcrOutput {
  lines: OcrLine[];
  fullText: string;
}

export async function runMacVisionOcr(
  imagePath: string,
  ocrBinaryPath: string,
  underRosetta = false,
): Promise<OcrOutput> {
  if (process.platform !== 'darwin') {
    throw new Error('离线标签识别目前仅支持 macOS');
  }
  if (!fs.existsSync(ocrBinaryPath)) {
    logError('ocr:missing-binary', new Error(`未找到本地识别组件：${ocrBinaryPath}`));
    throw new Error('应用不完整，请重新下载安装');
  }
  if (!fs.existsSync(imagePath)) {
    logError('ocr:missing-image', new Error(`未找到待识别图片：${imagePath}`));
    throw new Error('找不到这张图片，请重新选择或拍一张');
  }

  let stdout: string;
  try {
    // 转译运行的 Electron 会优先启动 x86_64 子进程。Vision 需要在宿主架构上读图。
    const command = underRosetta ? '/usr/bin/arch' : ocrBinaryPath;
    const args = underRosetta ? ['-arm64', ocrBinaryPath, imagePath] : [imagePath];
    const res = await execFileAsync(command, args, {
      // 新装后第一次运行要等系统加载识别模型，会慢很多
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (err) {
    logError('ocr:exec', err);
    const execErr = err as {
      code?: string | number;
      killed?: boolean;
      signal?: string | null;
      stderr?: Buffer | string;
    };
    const stderr = execErr?.stderr ? String(execErr.stderr) : '';

    if (execErr?.code === 'ETIMEDOUT' || (execErr?.killed && execErr?.signal === 'SIGTERM')) {
      throw new Error('识别超时了，首次使用时系统加载较慢，请稍等几秒再试一次', { cause: err });
    }
    if (execErr?.code === 'ENOENT' || execErr?.code === 'EACCES' || execErr?.code === 'ENOEXEC') {
      throw new Error('应用不完整，请重新下载安装', { cause: err });
    }
    if (execErr?.code === 3 || /image file not found/i.test(stderr)) {
      throw new Error('找不到这张图片，请重新选择或拍一张', { cause: err });
    }
    if (
      execErr?.code === 4 ||
      execErr?.code === 5 ||
      /vision handler error|vision ocr failed/i.test(stderr)
    ) {
      throw new Error('这张图片无法读取或已损坏，请换一张清晰照片或重新拍摄', { cause: err });
    }
    throw new Error(userGuide(err, 'ocr'), { cause: err });
  }

  let parsed: Partial<OcrOutput>;
  try {
    parsed = JSON.parse(stdout) as Partial<OcrOutput>;
  } catch (err) {
    logError('ocr:parse', err);
    throw new Error('这张图片无法识别，请靠近标签、避免反光后重新拍摄', { cause: err });
  }

  const lines = Array.isArray(parsed.lines) ? parsed.lines : [];
  const fullText =
    typeof parsed.fullText === 'string' ? parsed.fullText : lines.map((l) => l.text).join('\n');
  return { lines, fullText };
}
