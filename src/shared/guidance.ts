export type GuideContext =
  | 'startup'
  | 'export'
  | 'import'
  | '3mf'
  | 'export3mf'
  | 'ocr'
  | 'companion'
  | 'tls'
  | 'printer'
  | 'database';

interface ExtractedError {
  code: string;
  rawMessage: string;
  cleanedMessage: string;
  killedTimeout: boolean;
}

const IPC_PREFIX_PATTERNS = [
  /^Error invoking remote method ['"][^'"]+['"]:\s*/i,
  /^Error occurred in handler for ['"][^'"]+['"]:\s*/i,
  /^(?:TypeError|RangeError|SyntaxError|ReferenceError|URIError|Error):\s*/,
];

function stripElectronPrefix(text: string): string {
  let out = text.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const re of IPC_PREFIX_PATTERNS) {
      const next = out.replace(re, '').trim();
      if (next !== out) {
        out = next;
        changed = true;
      }
    }
  }
  return out;
}

function extractError(err: unknown): ExtractedError {
  let code = '';
  let rawMessage = '';
  let killedTimeout = false;

  if (typeof err === 'string') {
    rawMessage = err;
  } else if (err instanceof Error) {
    rawMessage = err.message || '';
    const extra = err as Error & {
      code?: unknown;
      killed?: unknown;
      signal?: unknown;
      cause?: unknown;
    };
    if (typeof extra.code === 'string') code = extra.code;
    if (extra.killed === true && extra.signal === 'SIGTERM') {
      killedTimeout = true;
    }
    if (!code && extra.cause && typeof extra.cause === 'object') {
      const causeCode = (extra.cause as { code?: unknown }).code;
      if (typeof causeCode === 'string') code = causeCode;
    }
  } else if (err && typeof err === 'object') {
    const obj = err as {
      code?: unknown;
      message?: unknown;
      error?: unknown;
      killed?: unknown;
      signal?: unknown;
    };
    if (typeof obj.code === 'string') code = obj.code;
    if (typeof obj.message === 'string') {
      rawMessage = obj.message;
    } else if (typeof obj.error === 'string') {
      rawMessage = obj.error;
    }
    if (obj.killed === true && obj.signal === 'SIGTERM') {
      killedTimeout = true;
    }
  }

  return {
    code: code.toUpperCase(),
    rawMessage,
    cleanedMessage: stripElectronPrefix(rawMessage),
    killedTimeout,
  };
}

const FORBIDDEN_PATTERNS: RegExp[] = [
  // 绝对路径（含中文路径和中文标点）
  /(?:^|[\s(:：，。、「【《（'"`])\/[^\s/\\:：，。、「」【】《》（）'"`]+/,
  // 多级路径与相对路径（含中文目录、logs/app.log 等）
  /[^\s/\\:：，。、「」【】《》（）'"`]+\/[^\s/\\:：，。、「」【】《》（）'"`]+/,
  // 家目录路径与相对路径前缀（~/、./、../）
  /(?:^|[\s(:：，。、「【《（'"`])(?:\.\.?\/|~\/)/,
  /~\//,
  // 盘符与反斜杠路径
  /[A-Za-z]:\\|\\[^\s\\]+/,
  // 堆栈与代码文件后缀
  /\n\s*at\s+/,
  /\bat\s+\S+\s*\(/,
  /\.(?:ts|tsx|js|jsx|mjs|cjs|swift|json|log|asar)\b/i,
  // 英文错误码与技术术语
  /\bE[A-Z]{2,}\b/,
  /\bERR_[A-Z0-9_]+\b/,
  /\b(?:JSON|OCR|HEX|SN|IPC|MQTT|TLS|SSL|HTTP|HTTPS|FTPS|UUID|RFID|XML|SQL|API|DOM|CLI|URL|STDERR|STDOUT|ENOENT|EACCES|EPERM|ENOSPC|EBUSY|EADDRINUSE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|ECONNRESET|ENOTFOUND)\b/i,
  /Access\s*Code/i,
  /错误码/,
  // 命令行与脚本
  /\b(?:node|npm|npx|yarn|pnpm|bash|zsh|curl|openssl|unzip|zip|chmod|sudo)\b/i,
  /\bscripts\//i,
  /`/,
  /\s--?[a-z]{2,}/i,
  // 内部 ID（UUID、带前缀的内部主键、长十六进制串）
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /\b(?:spec|spool|brand|scan|job|tray|slot|proj|cluster|std|img|pick|manual)[-_][a-z0-9]{4,}/i,
  /\b[0-9a-f]{12,}\b/i,
  // 代码/数据结构/异常名
  /[{}[\]]/,
  /\b(?:undefined|null|NaN|TypeError|SyntaxError|ReferenceError|RangeError|Error|Exception|syscall|errno)\b/,
  // 连续英文长句（通常是系统或库原文）
  /[A-Za-z]{3,}\s+[A-Za-z]{3,}\s+[A-Za-z]{3,}/,
];

function isSafeUserGuide(msg: string): boolean {
  const trimmed = msg.trim();
  if (trimmed.length < 4 || trimmed.length > 240) return false;
  if (trimmed.includes('\n')) return false;
  if (!/[\u4e00-\u9fff]/.test(trimmed)) return false;
  for (const re of FORBIDDEN_PATTERNS) {
    if (re.test(trimmed)) return false;
  }
  return true;
}

function fallbackForContext(context?: string): string {
  switch (context) {
    case 'startup':
      return '应用启动时遇到问题，请重启应用，如果反复出现请检查存储空间和文件夹权限';
    case 'export':
      return '导出备份失败，请换到「桌面」或「文稿」文件夹再试';
    case 'import':
      return '恢复备份失败，请确认选择的是本应用导出的备份文件后重试';
    case '3mf':
      return '打不开这个模型文件，请确认文件完整且未被其他应用占用，或用切片软件重新导出后再试';
    case 'export3mf':
      return '导出修改后的模型失败，原文件未受影响，请换到「桌面」或「文稿」文件夹重试';
    case 'ocr':
      return '没有认出来，请靠近标签、避免反光并拿稳后重新拍摄';
    case 'companion':
      return '手机扫码功能暂时不可用，请确认手机和电脑在同一个 Wi-Fi 下，并重启应用后再试';
    case 'tls':
      return '本地连接准备失败，请重启应用后再试';
    case 'printer':
      return '连不上打印机，请检查打印机是否开机、IP 地址是否正确，以及与电脑是否在同一局域网';
    case 'database':
      return '读取或保存耗材数据时出错，请重试，如果反复出现请重启应用并检查存储空间';
    default:
      return '操作没有成功，请稍后重试，如果反复出现请重启应用后再试';
  }
}

/**
 * 把任意系统或程序错误转为面向普通用户的可操作中文指引。
 * 绝不透传系统原文、英文错误码、内部 ID、路径、命令行或技术术语。
 */
export function userGuide(err: unknown, context?: string): string {
  const { code, rawMessage, cleanedMessage, killedTimeout } = extractError(err);
  const combined = `${code} ${rawMessage}`;

  if (/AMS 仅支持 1\.75 mm/.test(combined)) return '这卷线径不匹配，当前 AMS 仅支持 1.75 mm';
  if (/从 AMS 取下/.test(combined)) return '请先将这卷耗材从 AMS 取下再更换线径';
  if (/核对线径/.test(combined)) return '请核对线径，单位为毫米';

  // 1. 存储空间不足
  if (
    code === 'ENOSPC' ||
    code === 'EDQUOT' ||
    /\b(?:ENOSPC|EDQUOT)\b/i.test(combined) ||
    /no space left|disk full/i.test(combined)
  ) {
    if (context === 'export' || context === 'export3mf') {
      return '存储空间不足，请先清理一些空间，或换一个磁盘保存';
    }
    return '存储空间不足，请先清理电脑上的空间后再重试';
  }

  // 2. 端口被占用
  if (code === 'EADDRINUSE' || /\bEADDRINUSE\b/i.test(combined) || /address already in use/i.test(combined)) {
    if (context === 'companion') {
      return '手机扫码所需的本地端口被其他程序占用了，请关闭冲突程序后重启应用';
    }
    return '所需的本地端口被其他程序占用了，请关闭冲突程序后重启应用';
  }

  // 3. 超时
  if (
    killedTimeout ||
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|ERR_TIMED_OUT)\b/i.test(combined) ||
    /\b(?:timed out|timeout)\b/i.test(combined)
  ) {
    if (context === 'ocr') {
      return '识别超时了，首次使用时系统加载较慢，请稍等几秒再试一次';
    }
    if (context === 'printer') {
      return '连接打印机超时，请检查打印机是否开机、是否和电脑在同一个 Wi-Fi 下';
    }
    return '操作超时，请稍后重试';
  }

  // 4. 标签识别细分：仅组件明确缺失或无法执行时建议重装，区分丢图与坏图
  if (context === 'ocr') {
    if (/image file not found/i.test(combined)) {
      return '找不到这张图片，请重新选择或拍一张';
    }
    if (
      code === 'ENOEXEC' ||
      /未找到.*(?:OCR|识别)组件|build-ocr/i.test(combined) ||
      (/spawn\b/i.test(combined) &&
        (code === 'ENOENT' || code === 'EACCES' || /\b(?:ENOENT|EACCES|ENOEXEC)\b/i.test(combined)))
    ) {
      return '应用不完整，请重新下载安装';
    }
    if (
      /vision handler error|vision ocr failed|cannot decode|invalid image|unsupported image|cgimage|nsimage/i.test(
        combined,
      ) ||
      (/command failed:/i.test(combined) && /bambu-ocr/i.test(combined))
    ) {
      return '这张图片无法读取或已损坏，请换一张清晰照片或重新拍摄';
    }
    if (code === 'ENOENT' || /\bENOENT\b/i.test(combined) || /no such file or directory/i.test(combined)) {
      return '找不到这张图片，请重新选择或拍一张';
    }
  }

  // 5. 网络不可达或本地网络权限拦截
  if (
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'ENETDOWN' ||
    code === 'EHOSTDOWN' ||
    /\b(?:EHOSTUNREACH|ENETUNREACH|ENETDOWN|EHOSTDOWN|ERR_ADDRESS_UNREACHABLE)\b/i.test(combined) ||
    ((context === 'printer' || context === 'companion') && /\b(?:EPERM|EACCES)\b/i.test(combined))
  ) {
    if (context === 'printer') {
      return '无法访问打印机，请检查本地网络权限和打印机所在的网络。';
    }
    if (context === 'companion') return '无法建立手机连接，请检查局域网和本地网络权限。';
    return '网络连不上，请确认设备在同一个 Wi-Fi 下，并在「系统设置 > 隐私与安全性 > 本地网络」允许本应用';
  }

  // 6. 连接被拒绝
  if (code === 'ECONNREFUSED' || /\b(?:ECONNREFUSED|ERR_CONNECTION_REFUSED)\b/i.test(combined)) {
    if (context === 'printer') {
      return '打印机拒绝了连接，请核对打印机屏幕上的 IP 地址是否正确，并确认打印机已开机';
    }
    return '对方拒绝了连接，请核对地址是否正确，并确认对应设备已开启';
  }

  // 7. 连接中断
  if (
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ECONNABORTED' ||
    /\b(?:ECONNRESET|EPIPE|ECONNABORTED|ERR_CONNECTION_RESET)\b/i.test(combined) ||
    /socket hang up/i.test(combined)
  ) {
    if (context === 'printer') {
      return '与打印机的连接意外断开了，请检查网络是否稳定后重新连接';
    }
    return '连接意外中断了，请稍后重试';
  }

  // 8. 地址解析失败
  if (
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    /\b(?:ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED)\b/i.test(combined)
  ) {
    if (context === 'printer') {
      return '找不到这个打印机地址，请核对打印机屏幕上显示的 IP 地址';
    }
    return '找不到目标地址，请核对输入是否正确以及网络连接是否正常';
  }

  // 9. 权限不足或只读
  if (
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'EROFS' ||
    /\b(?:EACCES|EPERM|EROFS)\b/i.test(combined) ||
    /permission denied|operation not permitted|read-only file system/i.test(combined)
  ) {
    if (context === 'export' || context === 'export3mf') {
      return '没有这个位置的写入权限，请换到「文稿」或「桌面」文件夹再保存';
    }
    if (context === 'import' || context === '3mf') {
      return '没有权限读取这个文件，请把它移到「桌面」或「文稿」后再打开';
    }
    if (context === 'startup' || context === 'database') {
      return '应用没有数据文件夹的读写权限，请到「系统设置 > 隐私与安全性 > 文件与文件夹」检查授权后重试';
    }
    return '没有操作权限，请换到「桌面」或「文稿」文件夹，或检查系统隐私权限后重试';
  }

  // 10. 文件被占用或打开文件数过多
  if (
    code === 'EBUSY' ||
    code === 'EMFILE' ||
    code === 'ENFILE' ||
    code === 'ETXTBSY' ||
    /\b(?:EBUSY|EMFILE|ENFILE|ETXTBSY)\b/i.test(combined) ||
    /resource busy|too many open files/i.test(combined)
  ) {
    return '文件正被其他应用占用，请先关闭占用它的程序，稍后再试';
  }

  // 11. 文件不存在
  if (code === 'ENOENT' || /\bENOENT\b/i.test(combined) || /no such file or directory/i.test(combined)) {
    if (context === 'tls') {
      return '本地连接准备失败，请重启应用后再试';
    }
    if (context === 'import') {
      return '找不到选中的备份文件，可能已被移动或删除，请重新选择';
    }
    if (context === '3mf' || context === 'export3mf') {
      return '找不到这个模型文件，可能已被移动或删除，请重新打开';
    }
    if (context === 'export') {
      return '目标保存文件夹不存在，请重新选择保存位置';
    }
    return '找不到相关文件，可能已被移动或删除，请重新选择后再试';
  }

  // 12. 误选文件夹
  if (code === 'EISDIR' || code === 'ENOTDIR' || /\b(?:EISDIR|ENOTDIR)\b/i.test(combined)) {
    return '选择的不是具体文件，请重新选择一个有效的文件';
  }

  // 13. 文件或内容过大
  if (
    code === 'EFBIG' ||
    code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ||
    /\b(?:EFBIG|ERR_CHILD_PROCESS_STDIO_MAXBUFFER)\b/i.test(combined) ||
    /maxbuffer|payload too large|entity too large/i.test(combined)
  ) {
    if (context === 'ocr' || context === 'companion') {
      return '图片太大或内容过多，请靠近标签重新拍一张清晰照片再试';
    }
    return '文件太大，无法处理，请换一个小一点的文件再试';
  }

  // 14. 文件格式损坏或读取失败
  if (
    /\bSyntaxError\b|unexpected token|unexpected end|end-of-central-directory|cannot find zipfile|not a zip|bad zipfile|corrupt/i.test(
      combined,
    )
  ) {
    if (context === 'import') {
      return '这个备份文件格式不对或已损坏，请换一个由本应用导出的备份文件';
    }
    if (context === '3mf' || context === 'export3mf') {
      return '这个模型文件可能已损坏或格式不受支持，请用切片软件重新导出后再试';
    }
    if (context === 'database') {
      return '本地数据文件格式异常，请重启应用或从备份恢复';
    }
    if (context === 'ocr') {
      return '这张图片无法读取或已损坏，请换一张清晰照片或重新拍摄';
    }
    return '文件格式不对或已损坏，请换一个正常的文件再试';
  }

  // 15. 本地连接准备相关
  if (context === 'tls' && /\bopenssl\b|certificate|self[- ]signed/i.test(combined)) {
    return '本地连接准备失败，请重启应用后再试';
  }

  // 16. 仅当已去除前缀的文案本身是安全中文指引时才透传
  if (isSafeUserGuide(cleanedMessage)) {
    return cleanedMessage;
  }

  // 17. 按场景兜底
  return fallbackForContext(context);
}
