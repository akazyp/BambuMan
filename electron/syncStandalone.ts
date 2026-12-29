import path from 'node:path';
import { spawn } from 'node:child_process';
import { startSyncDaemon } from './syncDaemon';

// 旧版登录项使用 ELECTRON_RUN_AS_NODE。它不能读取钥匙串，转入同一应用的无窗口模式。
const index = process.argv.indexOf('--data-dir');
if (index < 0 || !process.argv[index + 1]) throw new Error('请指定后台同步的数据目录');
const dir = path.resolve(process.argv[index + 1]);
if (process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, ['--bambuman-sync', '--user-data-dir=' + dir], {
    env,
    stdio: 'ignore',
  });
  child.once('exit', (code) => process.exit(code ?? 1));
  process.once('SIGTERM', () => child.kill('SIGTERM'));
} else {
  startSyncDaemon(dir);
}
