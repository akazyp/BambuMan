// Only metadata from GitHub is inspected. Never execute PR text or display raw patches.
const areas = [
  [
    /^electron\/(?:inventory|db|restore|spool|scanLedger|labelStock|settings)/,
    '库存、备份与撤销',
    'tests/inventory.test.ts · tests/storage.test.ts · tests/undo.test.ts',
  ],
  [
    /^electron\/(?:sync|bambu|print|slice|ams)/,
    '设备、任务及自动扣料',
    'tests/print.test.ts · tests/printer.test.ts · qa/background.cjs',
  ],
  [
    /^(?:src\/mobile\/|mobile\.html|electron\/(?:companion|mobile|phone|scan|label|ocr)|native\/(?!dmg\.swift$))/,
    '手机会话和识别',
    'tests/companion.test.ts · tests/mobile.test.ts · qa/phone.cjs',
  ],
  [
    /^electron\/(?:main|preload|.*(?:Tls|Vault))/,
    '权限与凭据',
    'tests/vault.test.ts · tests/validation.test.ts',
  ],
  [
    /^(?:electron\/(?:model|threemf)|src\/.*[Pp]alette)/,
    '模型与配色',
    'tests/palette.test.ts · qa/palette.cjs',
  ],
  [/^src\/desktop\//, '桌面交互', 'qa/desktop.cjs · qa/interface.cjs'],
  [/^src\/shared\//, '共享规则与目录', 'tests/catalog.test.ts · tests/validation.test.ts'],
  [
    /^(?:LICENSE|licenses\/|THIRD_PARTY|\.github\/workflows\/|package(?:-lock)?\.json|scripts\/|build\/|native\/dmg\.swift$)/,
    '许可、依赖与发布',
    'check:licenses · test:automation · check:public',
  ],
];

// Read visible fragments once. A template comment can span lines or be left open.
// Separate the fragments so text across a comment never becomes a synthetic heading.
function withoutComments(body) {
  const parts = [];
  let offset = 0;
  while (offset < body.length) {
    const start = body.indexOf('<!--', offset);
    if (start < 0) {
      parts.push(body.slice(offset));
      break;
    }
    parts.push(body.slice(offset, start));
    const end = body.indexOf('-->', start + 4);
    if (end < 0) break;
    if (body.slice(start, end).includes('\n')) parts.push('\n');
    offset = end + 3;
  }
  return parts.join(' ');
}

function sections(body) {
  const parts = new Map();
  let key;
  for (const raw of withoutComments(body ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) {
      key = line
        .replace(/^#+\s+/, '')
        .trim()
        .toLowerCase();
    } else if (key && line && !/^[-*] \[[ x]\]/i.test(line)) {
      parts.set(key, (parts.get(key) || '') + line);
    }
  }
  return parts;
}

export function scopeReview(pr, files) {
  const paths = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const docs =
    paths.length > 0 &&
    paths.every((p) =>
      /^(?:docs\/|(?:README|CHANGELOG|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY)\.md$|\.github\/(?:ISSUE_TEMPLATE\/|pull_request_template\.md$))/.test(
        p,
      ),
    );
  const fields = sections(pr.body);
  const expected = fields.get('预期行为') || fields.get('预期结果') || fields.get('expected behavior');
  const checks = fields.get('验证') || fields.get('verification') || fields.get('tests');
  const conclusions = new Map();
  for (const path of paths) {
    for (const [re, name, coverage] of areas) {
      if (re.test(path)) conclusions.set(name, coverage);
    }
  }
  let reason;
  if (!files.length || pr.changed_files !== files.length)
    reason = 'File list incomplete. Split large changes.';
  else if (!docs && !expected)
    reason = 'Describe the expected behavior under ## 预期行为 or ## Expected behavior';
  else if (!docs && !checks) reason = 'Describe validation under ## 验证 or ## Verification';
  return { docs, reason, conclusions };
}

export function scopeSummary(pr, files, decision, result, verified) {
  const intro = [
    '### PR #' + Number(pr.number) + ' · ' + pr.head.sha.slice(0, 10),
    '',
    '**合并审查**　' + decision.description,
    '',
    '**当前提交的 Verify**　' + (verified ? '已通过' : '未通过或尚未完成'),
    '',
    '**变更范围**　' + (result.docs ? '文档' : '需验证行为') + '，共 ' + files.length + ' 个文件',
    '',
    ...[...result.conclusions].map(([name, coverage]) => '- ' + name + '　' + coverage),
    '',
    '#### 改动位置',
    '',
  ];
  for (const f of files.slice(0, 60)) {
    // A filename, title or body from a fork must never become Markdown or a runner command.
    if (!/^[a-zA-Z0-9_./-]+$/.test(f.filename) || f.filename.includes('..')) {
      intro.push('- 文件名超出公开范围，详见 Files changed');
      continue;
    }
    const line = f.patch?.match(/^@@ -\d+(?:,\d+)? \+(\d+)/m)?.[1];
    intro.push('- `' + f.filename + (line && line !== '0' ? ':' + line : '') + '`');
  }
  if (files.length > 60) intro.push('- 其余改动见 Files changed');
  intro.push(
    '',
    '这里只核对验收说明是否齐全并列出相关检查。业务结论取决于测试断言，外部贡献还需维护者批准本次提交。',
    '',
  );
  return intro.join('\n') + '\n';
}
