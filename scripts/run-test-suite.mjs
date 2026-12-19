import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const suite = (process.argv[2] ?? '').trim();

if (!suite) {
  process.stderr.write(
    'Missing SUITE pattern. Usage: make test-suite SUITE=<pattern> (for example, make test-suite SUITE=listing or SUITE=tests/core/listing.test.ts)\n',
  );
  process.exit(2);
}

const logDir = join(process.cwd(), '.build', 'logs');
mkdirSync(logDir, { recursive: true });
const reportPath = join(logDir, `test-suite-${process.pid}.json`);
const jestBin = join(process.cwd(), 'node_modules', '.bin', 'jest');

try {
  const result = spawnSync(
    jestBin,
    [`--testPathPatterns=${suite}`, '--passWithNoTests=false', '--json', `--outputFile=${reportPath}`],
    { encoding: 'utf8' },
  );

  if (result.error) {
    process.stderr.write(`FAIL ${suite}: failed to run Jest (${result.error.message})\n`);
    process.exit(1);
  }

  let report = null;
  if (existsSync(reportPath)) {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  }

  const totalTests = Number(report?.numTotalTests ?? 0);
  const passedTests = Number(report?.numPassedTests ?? 0);
  const failedTests = Number(report?.numFailedTests ?? 0);
  const passedSuites = Number(report?.numPassedTestSuites ?? 0);
  const executedTests = passedTests + failedTests;

  if (totalTests === 0 || executedTests === 0) {
    process.stderr.write(`FAIL ${suite}: 0 tests executed (check the SUITE pattern).\n`);
    if (result.stderr?.trim()) process.stderr.write(`${result.stderr.trim()}\n`);
    process.exit(result.status && result.status !== 0 ? result.status : 1);
  }

  if (result.status !== 0 || failedTests > 0 || !report?.success) {
    process.stderr.write(
      `FAIL ${suite}: ${failedTests} failed, ${passedTests} passed (${totalTests} total).\n`,
    );
    if (result.stderr?.trim()) process.stderr.write(`${result.stderr.trim()}\n`);
    if (result.stdout?.trim()) process.stderr.write(`${result.stdout.trim()}\n`);
    process.exit(result.status && result.status !== 0 ? result.status : 1);
  }

  process.stdout.write(`PASS ${suite}: ${passedTests} tests in ${passedSuites} suite(s)\n`);
} finally {
  if (existsSync(reportPath)) {
    rmSync(reportPath, { force: true });
  }
}
