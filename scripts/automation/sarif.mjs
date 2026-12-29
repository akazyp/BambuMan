import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function inspect(report) {
  const findings = [];
  if (!Array.isArray(report.runs) || !report.runs.length) throw new Error('No analysis results');
  for (const run of report.runs) {
    if (!Array.isArray(run.results) || run.invocations?.some((i) => i.executionSuccessful === false))
      throw new Error('Analysis incomplete');
    const tools = [run.tool.driver, ...(run.tool.extensions || [])];
    const rules = new Map(tools.flatMap((t) => t.rules || []).map((r) => [r.id, r]));
    for (const row of run.results) {
      const rule = rules.get(row.ruleId);
      const level = row.level || rule?.defaultConfiguration?.level || 'warning';
      const severity = Number(rule?.properties?.['security-severity'] || 0);
      const loc = row.locations?.[0]?.physicalLocation;
      findings.push({
        id: row.ruleId,
        file: loc?.artifactLocation?.uri,
        line: loc?.region?.startLine,
        block: level === 'error' || severity >= 7,
      });
    }
  }
  return findings;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const dir = process.argv[2];
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.sarif'));
  if (!files.length) throw new Error('CodeQL did not produce a report');
  const findings = files.flatMap((name) =>
    inspect(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))),
  );
  for (const finding of findings) console.log(JSON.stringify(finding));
  const blocked = findings.filter((f) => f.block).length;
  console.log('CodeQL results: ' + findings.length + ' total, ' + blocked + ' blocking');
  if (blocked) process.exitCode = 1;
}
