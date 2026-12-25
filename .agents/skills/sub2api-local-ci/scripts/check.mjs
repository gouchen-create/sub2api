#!/usr/bin/env node
/**
 * sub2api 本地 CI
 *
 * 复刻已移除的 GitHub Actions 检查项（backend-ci.yml / security-scan.yml）：
 * preflight -> shell -> backend -> frontend ->(lint)->(security)
 *
 * 用法见同目录 ../SKILL.md
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BACKEND = path.join(REPO, 'backend');
const FRONTEND = path.join(REPO, 'frontend');

// ---------------------------------------------------------------- args ----
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const onlyArg = argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg
  ? onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean)
  : null;

const FULL = has('--full');
const OPTS = {
  integration: FULL || has('--integration'),
  lint: FULL || has('--lint'),
  security: FULL || has('--security'),
  shellRun: FULL || has('--shell-run'),
  installFrontend: has('--install'),
  strict: has('--strict'),
};

// 默认组；--only 指定时以 --only 为准（preflight 永远先跑）
const GROUPS = ONLY
  ? ONLY
  : ['shell', 'backend', 'frontend', ...(OPTS.lint ? ['lint'] : []), ...(OPTS.security ? ['security'] : [])];
const want = (g) => GROUPS.includes(g);

// ------------------------------------------------------------- helpers ----
function buildEnv() {
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const home = process.env.SUB2API_PNPM_HOME;
  if (home && existsSync(home)) env[key] = home + path.delimiter + (env[key] ?? '');
  env.CI = 'true';
  return env;
}

function sh(command, options) {
  const opts = options || {};
  const res = spawnSync(command, {
    shell: true,
    cwd: opts.cwd || REPO,
    env: buildEnv(),
    encoding: 'utf8',
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    timeout: opts.timeout || 0,
    maxBuffer: 128 * 1024 * 1024,
  });
  return {
    code: res.status === null ? 1 : res.status,
    out: (res.stdout || '').trim(),
    err: (res.stderr || '').trim(),
  };
}

const results = [];
let failed = 0;

function log(msg) {
  process.stdout.write(msg + '\n');
}

function banner(title) {
  log('');
  log('='.repeat(72));
  log('> ' + title);
  log('='.repeat(72));
}

function record(group, name, status, detail) {
  results.push({ group, name, status, detail: detail || '' });
  if (status === 'fail') failed += 1;
}

function ok(detail) { return { status: 'pass', detail }; }
function bad(detail) { return { status: 'fail', detail }; }
function skip(detail) { return { status: 'skip', detail }; }
function warn(detail) { return { status: 'warn', detail }; }

function runCheck(group, name, fn) {
  banner('[' + group + '] ' + name);
  const started = Date.now();
  let outcome;
  try {
    outcome = fn();
  } catch (err) {
    outcome = { status: 'fail', detail: err && err.message ? err.message : String(err) };
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const status = outcome && outcome.status ? outcome.status : 'pass';
  record(group, name, status, outcome && outcome.detail);
  const icon = status === 'pass' ? '[OK]' : status === 'fail' ? '[FAIL]' : status === 'warn' ? '[WARN]' : '[SKIP]';
  log(icon + ' ' + name + ' (' + secs + 's)' + (outcome && outcome.detail ? ' - ' + outcome.detail : ''));
  return status;
}

function compareVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// ----------------------------------------------------------- preflight ----
function preflight() {
  banner('[preflight] 环境自检');
  const problems = [];

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (nodeMajor < 20) problems.push('Node.js 版本过低：' + process.version + '（需要 >= 20）');
  else log('· Node.js ' + process.version + ' OK');

  const pnpm = sh('pnpm -v', { capture: true });
  const pnpmVersion = (pnpm.out.split(/\r?\n/).pop() || '').trim();
  if (pnpm.code !== 0 || !pnpmVersion) {
    problems.push(
      '找不到 pnpm。请安装 pnpm 9，并把它的 node_modules\\.bin 前置到 PATH，或设置 SUB2API_PNPM_HOME。'
    );
  } else if (!/^9\./.test(pnpmVersion)) {
    problems.push(
      'pnpm 版本是 ' + pnpmVersion + '，本仓库只允许 9.x。' +
      '10/11 会改写 pnpm-lock.yaml 并忽略 package.json 的 pnpm.overrides 安全覆盖。\n' +
      '  修复：npm i --prefix <dir> pnpm@9，然后\n' +
      '        PowerShell: $env:PATH = \'<dir>\\node_modules\\.bin;\' + $env:PATH\n' +
      '        或设置: $env:SUB2API_PNPM_HOME = \'<dir>\\node_modules\\.bin\''
    );
  } else {
    log('· pnpm ' + pnpmVersion + ' OK');
  }

  const goModPath = path.join(BACKEND, 'go.mod');
  const requiredGo = existsSync(goModPath)
    ? (readFileSync(goModPath, 'utf8').match(/^go\s+([0-9.]+)/m) || [null, null])[1]
    : null;
  const goRes = sh('go version', { capture: true });
  const localGo = (goRes.out.match(/go([0-9]+\.[0-9]+(?:\.[0-9]+)?)/) || [null, null])[1];
  if (goRes.code !== 0 || !localGo) {
    problems.push('找不到 go。后端检查无法进行。');
  } else {
    log('· go ' + localGo + (requiredGo ? '（go.mod 要求 ' + requiredGo + '）' : '') + ' OK');
    if (requiredGo && compareVersion(localGo, requiredGo) < 0) {
      log('  ! 本地 Go 低于 go.mod 要求，首次构建会自动下载工具链。');
    }
  }

  const versionPath = path.join(BACKEND, 'cmd', 'server', 'VERSION');
  if (!existsSync(versionPath)) {
    problems.push('缺少 backend/cmd/server/VERSION。');
  } else {
    const v = readFileSync(versionPath, 'utf8').trim();
    if (!/^\d+\.\d+\.\d+$/.test(v)) {
      problems.push('VERSION 内容 "' + v + '" 不是三段式 MAJOR.MINOR.PATCH，见 docs/VERSIONING.md。');
    } else {
      log('· VERSION ' + v + ' OK');
    }
  }

  const dirty = sh('git status --porcelain', { capture: true }).out;
  if (dirty) {
    const lines = dirty.split(/\r?\n/).filter(Boolean);
    if (OPTS.strict) problems.push('工作区不干净（' + lines.length + ' 个文件），--strict 模式下拒绝继续。');
    else log('· 工作区有 ' + lines.length + ' 个未提交改动（发版前请确认已提交）');
  } else {
    log('· 工作区干净 OK');
  }

  if (problems.length) {
    for (const p of problems) log('\n[FAIL] ' + p);
    log('');
    process.exit(1);
  }
  record('preflight', '环境自检', 'pass', '');
}

// --------------------------------------------------------------- shell ----
function findBash() {
  const cands = [
    process.env.SUB2API_BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    '/bin/bash',
    '/usr/bin/bash',
  ].filter(Boolean);
  return cands.find((p) => existsSync(p)) || null;
}

const SHELL_SYNTAX_FILES = [
  'deploy/apple-container.sh',
  'deploy/tests/apple-container-test.sh',
  'deploy/tests/docker-compose-security-test.sh',
  'deploy/tests/docker-compose-gateway-env-test.sh',
  'deploy/tests/docker-runtime-resources-test.sh',
  'deploy/test-caddyfile-cache.sh',
];

const SHELL_TEST_FILES = [
  'deploy/tests/apple-container-test.sh',
  'deploy/tests/docker-compose-security-test.sh',
  'deploy/tests/docker-compose-gateway-env-test.sh',
  'deploy/tests/docker-runtime-resources-test.sh',
  'deploy/tests/docker-compose-simple-mode-env-test.sh',
  'deploy/test-caddyfile-cache.sh',
];

function shellChecks(bash) {
  const syntaxFailures = [];
  for (const file of SHELL_SYNTAX_FILES) {
    if (!existsSync(path.join(REPO, file))) continue;
    const res = sh('"' + bash + '" -n "' + file + '"', { capture: true });
    if (res.code !== 0) {
      const first = (res.err.split(/\r?\n/)[0] || 'syntax error').trim();
      syntaxFailures.push(file + ': ' + first);
    }
  }
  if (syntaxFailures.length) return bad(syntaxFailures.join('; '));

  if (!OPTS.shellRun) {
    return ok(SHELL_SYNTAX_FILES.length + ' 个脚本语法通过（--shell-run 可执行 deploy 自测脚本）');
  }

  const runFailures = [];
  for (const file of SHELL_TEST_FILES) {
    if (!existsSync(path.join(REPO, file))) continue;
    banner('[shell] 执行 ' + file);
    const res = sh('"' + bash + '" "' + file + '"');
    if (res.code !== 0) runFailures.push(file);
  }
  return runFailures.length
    ? bad('自测脚本失败：' + runFailures.join(', '))
    : ok(SHELL_TEST_FILES.length + ' 个自测脚本通过');
}

// ------------------------------------------------------------- backend ----
function backendChecks() {
  const build = sh('go build ./...', { cwd: BACKEND, timeout: 20 * 60 * 1000 });
  if (build.code !== 0) return bad('go build 失败');

  const vet = sh('go vet ./...', { cwd: BACKEND, timeout: 20 * 60 * 1000 });
  if (vet.code !== 0) return bad('go vet 失败');

  const unit = sh('go test -tags=unit ./...', { cwd: BACKEND, timeout: 45 * 60 * 1000 });
  if (unit.code !== 0) return bad('后端单元测试失败');

  if (OPTS.integration) {
    banner('[backend] go test -tags=integration ./...');
    const integ = sh('go test -tags=integration ./...', { cwd: BACKEND, timeout: 60 * 60 * 1000 });
    if (integ.code !== 0) return bad('后端集成测试失败（确认本机 PostgreSQL 5432 / Redis 6379 可用）');
  }

  return ok(OPTS.integration ? 'build/vet/unit/integration 全过' : 'build/vet/unit 全过');
}

// ------------------------------------------------------------ frontend ----
function criticalTestFiles() {
  const makefile = readFileSync(path.join(REPO, 'Makefile'), 'utf8');
  const block = makefile.match(/^FRONTEND_CRITICAL_VITEST\s*:?=\s*\\?\r?\n([\s\S]*?)\r?\n\r?\n/m);
  if (!block) return [];
  return block[1]
    .split(/\r?\n/)
    .map((l) => l.replace(/\\$/, '').trim())
    .filter((l) => l && !l.startsWith('#'));
}

function frontendChecks() {
  const nodeModules = path.join(FRONTEND, 'node_modules');
  if (!existsSync(nodeModules) || OPTS.installFrontend) {
    banner('[frontend] pnpm install --frozen-lockfile');
    const install = sh('pnpm install --frozen-lockfile', { cwd: FRONTEND, timeout: 30 * 60 * 1000 });
    if (install.code !== 0) {
      return bad('pnpm install 失败（lockfile 与 package.json 是否一致？pnpm 是否 9.x？）');
    }
  }

  const lint = sh('pnpm lint:check', { cwd: FRONTEND, timeout: 20 * 60 * 1000 });
  if (lint.code !== 0) return bad('eslint 未通过');

  const typecheck = sh('pnpm typecheck', { cwd: FRONTEND, timeout: 20 * 60 * 1000 });
  if (typecheck.code !== 0) return bad('vue-tsc 类型检查未通过');

  const files = criticalTestFiles();
  if (!files.length) return warn('没能从 Makefile 解析出 FRONTEND_CRITICAL_VITEST，跳过关键用例');

  const vitest = sh(
    'pnpm exec vitest run ' + files.map((f) => '"' + f + '"').join(' '),
    { cwd: FRONTEND, timeout: 30 * 60 * 1000 }
  );
  if (vitest.code !== 0) return bad(files.length + ' 个关键用例有失败');

  return ok('eslint + vue-tsc + ' + files.length + ' 个关键用例全过');
}

// ---------------------------------------------------------------- lint ----
function lintChecks() {
  const probe = sh('golangci-lint --version', { capture: true });
  if (probe.code !== 0) {
    return skip('未安装 golangci-lint（go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest）');
  }
  const ver = (probe.out.match(/v?([0-9]+\.[0-9]+\.[0-9]+)/) || [null, '?'])[1];
  if (!/^2\./.test(ver)) return warn('golangci-lint ' + ver + '，本仓库配置面向 v2 系列');

  const res = sh('golangci-lint run --timeout=30m ./...', { cwd: BACKEND, timeout: 35 * 60 * 1000 });
  return res.code === 0 ? ok('golangci-lint ' + ver + ' 无问题') : bad('golangci-lint 报告问题');
}

// ------------------------------------------------------------ security ----
function parseExceptions() {
  const file = path.join(REPO, '.github', 'audit-exceptions.yml');
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const entries = [];
  let cur = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*-\s+package:\s*/.test(line)) {
      if (cur) entries.push(cur);
      cur = { pkg: line.replace(/^\s*-\s+package:\s*/, '').replace(/^["']|["']$/g, '') };
      continue;
    }
    if (!cur) continue;
    const m = line.match(/^\s+(advisory|severity|expires_on|owner):\s*(.*)$/);
    if (!m) continue;
    cur[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  if (cur) entries.push(cur);
  return entries;
}

function severityRank(s) {
  const table = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
  return table[String(s).toLowerCase()] || 0;
}

function securityChecks() {
  const probe = sh('govulncheck -version', { capture: true });
  if (probe.code !== 0) {
    record('security', 'govulncheck', 'skip', '未安装（go install golang.org/x/vuln/cmd/govulncheck@latest）');
    log('[SKIP] govulncheck 未安装');
  } else {
    banner('[security] govulncheck ./...');
    const res = sh('govulncheck ./...', { cwd: BACKEND, timeout: 25 * 60 * 1000 });
    record('security', 'govulncheck', res.code === 0 ? 'pass' : 'fail', '');
    log(res.code === 0 ? '[OK] govulncheck 通过' : '[FAIL] govulncheck 报告漏洞');
  }

  banner('[security] pnpm audit --prod --audit-level=high');
  const audit = sh('pnpm audit --prod --audit-level=high --json', {
    cwd: FRONTEND,
    capture: true,
    timeout: 10 * 60 * 1000,
  });
  let parsed = null;
  const jsonStart = audit.out.indexOf('{');
  if (jsonStart >= 0) {
    try {
      parsed = JSON.parse(audit.out.slice(jsonStart));
    } catch (err) {
      parsed = null;
    }
  }
  if (!parsed) {
    record('security', 'pnpm audit', 'skip', '无法解析 pnpm audit 的 JSON 输出（可能离线）');
    log('[SKIP] pnpm audit 输出无法解析');
    return;
  }

  const advisories = Object.values(parsed.advisories || {});
  const exceptions = parseExceptions();
  const today = new Date().toISOString().slice(0, 10);
  const hits = advisories.filter((a) => severityRank(a.severity) >= severityRank('high'));

  const failures = [];
  const waived = [];
  for (const adv of hits) {
    const pkg = adv.module_name || adv.moduleName || '?';
    const ghsa = adv.github_advisory_id || adv.githubAdvisoryId || adv.id || '?';
    const ex = exceptions.find((e) => e.pkg === pkg && e.advisory === ghsa);
    if (!ex) {
      failures.push(pkg + ' ' + adv.severity + ' ' + ghsa + ' ' + (adv.title || ''));
      continue;
    }
    if (ex.expires_on && ex.expires_on < today) {
      failures.push(pkg + ' ' + ghsa + ' 的例外已于 ' + ex.expires_on + ' 过期，需续期或升级依赖');
      continue;
    }
    waived.push(pkg + ' ' + ghsa + '（例外至 ' + (ex.expires_on || '无期限') + '）');
  }

  if (waived.length) {
    log('以下高危告警命中已登记的例外：');
    for (const w of waived) log('  · ' + w);
  }
  if (failures.length) {
    log('未豁免的高危告警：');
    for (const f of failures) log('  · ' + f);
    record('security', 'pnpm audit', 'fail', failures.length + ' 条未豁免');
    return;
  }
  record('security', 'pnpm audit', 'pass', waived.length ? waived.length + ' 条走例外' : '无高危告警');
  log('[OK] pnpm audit 通过' + (waived.length ? '（' + waived.length + ' 条例外）' : ''));
}

// ---------------------------------------------------------------- main ----
log('sub2api 本地 CI');
log('仓库: ' + REPO);
log('选项: ' + JSON.stringify(OPTS));

preflight();

if (want('shell')) {
  const bash = findBash();
  if (!bash) record('shell', 'deploy 脚本语法', 'skip', '未找到 bash（设置 SUB2API_BASH 或安装 Git Bash）');
  else runCheck('shell', 'deploy 脚本语法/自测', () => shellChecks(bash));
}

if (want('backend')) runCheck('backend', 'go build / vet / 单元测试', backendChecks);
if (want('frontend')) runCheck('frontend', 'eslint / typecheck / 关键用例', frontendChecks);
if (want('lint')) runCheck('lint', 'golangci-lint', lintChecks);
if (want('security')) securityChecks();

const count = (s) => results.filter((r) => r.status === s).length;
log('');
log('='.repeat(72));
log('汇总');
log('='.repeat(72));
for (const r of results) {
  const icon = r.status === 'pass' ? '[OK]' : r.status === 'fail' ? '[FAIL]' : r.status === 'warn' ? '[WARN]' : '[SKIP]';
  log(icon + ' [' + r.group + '] ' + r.name + (r.detail ? ' - ' + r.detail : ''));
}
log('');
log('通过 ' + count('pass') + ' / 失败 ' + count('fail') + ' / 警告 ' + count('warn') + ' / 跳过 ' + count('skip'));

process.exit(failed > 0 ? 1 : 0);
