#!/usr/bin/env node
/**
 * sub2api 生产发布
 *
 * 本地构建 -> 上传二进制 -> 服务器增量造镜像 -> 切 compose -> 校验 -> 回滚点。
 * 用法见同目录 ../SKILL.md
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BACKEND = path.join(REPO, 'backend');
const FRONTEND = path.join(REPO, 'frontend');
const VERSION_FILE = path.join(BACKEND, 'cmd', 'server', 'VERSION');

const HOST = process.env.SUB2API_SSH_HOST || 'chenshu-prod';
const REMOTE_DIR = process.env.SUB2API_REMOTE_DIR || '/opt/sub2api';
const HEALTH_URL = process.env.SUB2API_HEALTH_URL || 'https://chenshuapi.com/health';
const COMPOSE_CHAIN =
  'docker compose -f docker-compose.local.yml -f compose.caddy.yml -f compose.hotfix.yml -f compose.announce.yml';
const OVERRIDE_FILE = process.env.SUB2API_OVERRIDE_FILE || 'compose.announce.yml';

// ---------------------------------------------------------------- args ----
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valueOf = (f) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
};

const BUMP = valueOf('--bump');
const SET_VERSION = valueOf('--version');
const ROLLBACK = valueOf('--rollback');
const DRY = has('--dry-run');
const SKIP_CHECK = has('--skip-check');
const NOTES = valueOf('--notes');

if (BUMP && !['patch', 'minor', 'major'].includes(BUMP)) fail('--bump 只接受 patch | minor | major');
if (has('--rollback') && !ROLLBACK) fail('用法：--rollback <版本号，如 0.3.0>');

// ------------------------------------------------------------- helpers ----
function log(msg) {
  process.stdout.write(msg + '\n');
}

function step(title) {
  log('');
  log('='.repeat(72));
  log('> ' + title);
  log('='.repeat(72));
}

function fail(msg) {
  log('');
  log('[FAIL] ' + msg);
  process.exit(1);
}

function withPnpmPath(base) {
  const env = { ...base };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const home = process.env.SUB2API_PNPM_HOME;
  if (home && existsSync(home)) env[key] = home + path.delimiter + (env[key] || '');
  return env;
}

function run(command, options) {
  const opts = options || {};
  const res = spawnSync(command, {
    shell: true,
    cwd: opts.cwd || REPO,
    env: withPnpmPath({ ...process.env, ...(opts.env || {}) }),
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

function must(command, options, what) {
  const res = run(command, options);
  if (res.code !== 0) {
    log('[FAIL] ' + what);
    log('  命令: ' + command);
    if (res.err) log('  stderr: ' + res.err.split(/\r?\n/).slice(-6).join(' | '));
    process.exit(1);
  }
  return res;
}

/** 远端执行一段 shell 脚本（整段用双引号包住，内部只用单引号，避免 cmd 转义地狱） */
function remote(script, what) {
  if (DRY) {
    log('[dry-run] 远端将执行: ' + script.replace(/\s+/g, ' ').slice(0, 160));
    return { code: 0, out: '', err: '' };
  }
  const res = run('ssh -o BatchMode=yes ' + HOST + ' "' + script + '"', { capture: true, timeout: 30 * 60 * 1000 });
  if (res.code !== 0) {
    log('[FAIL] 远端步骤失败: ' + (what || ''));
    log('  命令: ssh ' + HOST + ' "' + script + '"');
    if (res.err) log('  stderr: ' + res.err.split(/\r?\n/).slice(-8).join(' | '));
    process.exit(1);
  }
  return res;
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function readVersion() {
  const raw = readFileSync(VERSION_FILE, 'utf8').trim();
  const m = raw.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) fail('VERSION 内容 "' + raw + '" 不是三段式 MAJOR.MINOR.PATCH，见 docs/VERSIONING.md');
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), text: raw };
}

function bumpVersion(v, kind) {
  if (kind === 'major') return (v.major + 1) + '.0.0';
  if (kind === 'minor') return v.major + '.' + (v.minor + 1) + '.0';
  return v.major + '.' + v.minor + '.' + (v.patch + 1);
}

// -------------------------------------------------------------- preflight ----
function preflight() {
  step('预检');
  const problems = [];

  const pnpm = run('pnpm -v', { capture: true });
  const pnpmVersion = (pnpm.out.split(/\r?\n/).pop() || '').trim();
  if (pnpm.code !== 0 || !/^9\./.test(pnpmVersion)) {
    problems.push('pnpm 必须是 9.x，当前: ' + (pnpmVersion || '未安装') + '（设置 SUB2API_PNPM_HOME 或前置 PATH）');
  } else {
    log('· pnpm ' + pnpmVersion);
  }

  const go = run('go version', { capture: true });
  if (go.code !== 0) problems.push('找不到 go');
  else log('· ' + go.out.split(/\r?\n/)[0]);

  const branch = run('git rev-parse --abbrev-ref HEAD', { capture: true }).out;
  log('· 分支 ' + branch);
  if (!/^chenshuapi-/.test(branch) && branch !== 'main') {
    log('  ! 当前不是 chenshuapi-* 分支，确认这是你要发布的分支');
  }

  const dirty = run('git status --porcelain', { capture: true }).out;
  if (dirty) {
    const n = dirty.split(/\r?\n/).filter(Boolean).length;
    log('  ! 工作区有 ' + n + ' 个未提交改动：线上产物将无法用 commit 精确溯源（建议先提交）');
  } else {
    log('· 工作区干净');
  }

  const sshProbe = run('ssh -o BatchMode=yes -o ConnectTimeout=15 ' + HOST + ' true', { capture: true });
  if (sshProbe.code !== 0) problems.push('ssh 到 ' + HOST + ' 失败（检查 ~/.ssh/config 与私钥）');
  else log('· ssh ' + HOST + ' 可达');

  let baseImage = '';
  if (sshProbe.code === 0) {
    const img = run(
      'ssh -o BatchMode=yes ' + HOST + ' "docker inspect sub2api --format \'{{.Config.Image}}\'"',
      { capture: true }
    );
    baseImage = img.out.split(/\r?\n/).filter(Boolean).pop() || '';
    if (!baseImage) problems.push('无法读取线上当前镜像 tag（容器 sub2api 是否在运行？）');
    else log('· 线上镜像 ' + baseImage);

    const free = run("ssh -o BatchMode=yes " + HOST + " \"df -Pk / | awk 'NR==2{print $4}'\"", { capture: true });
    const freeKb = Number((free.out.split(/\r?\n/).filter(Boolean).pop() || '0').trim());
    const freeGb = freeKb / 1024 / 1024;
    log('· 服务器剩余磁盘 ' + freeGb.toFixed(1) + ' GB');
    if (freeGb < 6) problems.push('服务器磁盘剩余不足 6GB（当前 ' + freeGb.toFixed(1) + 'GB），先清理 /opt/sub2api/cleanup-space.sh');
  }

  if (problems.length) {
    for (const p of problems) log('[FAIL] ' + p);
    process.exit(1);
  }
  return { baseImage };
}

// ------------------------------------------------------------------ build ----
function buildBinary(version) {
  step('构建');
  const commit = run('git rev-parse --short HEAD', { capture: true }).out;
  if (DRY) {
    log('[dry-run] 跳过实际构建（版本 ' + version + ' / commit ' + commit + '）');
    return { file: '', digest: '(dry-run)', commit };
  }
  const date = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const outDir = path.join(os.tmpdir(), 'sub2api-build-' + version);
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'sub2api');

  log('· 版本 ' + version + ' / commit ' + commit + ' / ' + date);

  must('pnpm build', { cwd: FRONTEND, timeout: 30 * 60 * 1000 }, '前端构建失败');

  const ldflags =
    '-s -w -X main.Version=' + version + ' -X main.Commit=' + commit + ' -X main.Date=' + date;
  must(
    'go build -trimpath -ldflags "' + ldflags + '" -o "' + outFile + '" ./cmd/server',
    {
      cwd: BACKEND,
      timeout: 40 * 60 * 1000,
      env: { CGO_ENABLED: '0', GOOS: 'linux', GOARCH: 'amd64' },
    },
    '后端交叉编译失败'
  );

  if (!existsSync(outFile)) fail('没生成二进制: ' + outFile);
  const size = statSync(outFile).size;
  const digest = sha256File(outFile);
  log('· 二进制 ' + (size / 1024 / 1024).toFixed(1) + ' MB');
  log('· sha256 ' + digest);
  return { file: outFile, digest, commit };
}

// ----------------------------------------------------------------- upload ----
function upload(binary, version) {
  step('上传到服务器');
  const remoteDir = REMOTE_DIR + '/builds/hotfix-' + version;
  remote('mkdir -p ' + remoteDir, '创建构建目录');

  if (DRY) {
    log('[dry-run] scp ' + binary.file + ' ' + HOST + ':' + remoteDir + '/sub2api');
    return remoteDir;
  }

  must(
    'scp -q "' + binary.file + '" ' + HOST + ':' + remoteDir + '/sub2api',
    { timeout: 30 * 60 * 1000 },
    '上传二进制失败'
  );
  const remoteDigest = remote('sha256sum ' + remoteDir + '/sub2api | cut -d" " -f1', '校验远端 sha256');
  const got = (remoteDigest.out.split(/\r?\n/).filter(Boolean).pop() || '').trim();
  if (got !== binary.digest) fail('上传后 sha256 不一致：本地 ' + binary.digest + ' / 远端 ' + got);
  log('· sha256 一致');
  return remoteDir;
}

// ------------------------------------------------------------------ image ----
function buildImage(baseImage, version, remoteDir) {
  step('服务器上构建增量镜像');
  const dockerfile = 'FROM ' + baseImage + '\nCOPY --chmod=0755 --chown=sub2api:sub2api sub2api /app/sub2api\n';
  const b64 = Buffer.from(dockerfile, 'utf8').toString('base64');
  remote('echo ' + b64 + ' | base64 -d > ' + remoteDir + '/Dockerfile', '写入 Dockerfile');
  log('· Dockerfile: FROM ' + baseImage + ' + COPY sub2api');

  remote(
    'cd ' + remoteDir + ' && docker build -t sub2api:' + version + ' .',
    'docker build 镜像 sub2api:' + version
  );
  log('· 镜像 sub2api:' + version + ' 构建完成');
}

// ----------------------------------------------------------------- switch ----
function switchImage(oldImage, newImage) {
  step('切换容器');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  remote(
    'cd ' + REMOTE_DIR + ' && cp ' + OVERRIDE_FILE + ' ' + OVERRIDE_FILE + '.bak-before-' + stamp,
    '备份 compose'
  );

  remote(
    'cd ' + REMOTE_DIR + ' && sed -i \'s|image: ' + oldImage + '|image: ' + newImage + '|\' ' + OVERRIDE_FILE +
      " && grep -n 'image: " + newImage + "' " + OVERRIDE_FILE,
    '改写 compose 的 image 行'
  );

  remote(
    'cd ' + REMOTE_DIR + ' && ' + COMPOSE_CHAIN + ' up -d --no-deps --force-recreate sub2api',
    '重建 sub2api 容器'
  );
}

// ---------------------------------------------------------------- verify ----
function verify(expectedVersion) {
  step('校验');
  let healthy = false;
  for (let i = 1; i <= 24; i += 1) {
    const res = remote(
      'docker inspect sub2api --format \'{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}\'',
      '查询容器状态'
    );
    const state = res.out.split(/\r?\n/).filter(Boolean).pop() || '';
    log('  [' + i * 5 + 's] ' + state);
    if (state === 'running/healthy' || state === 'running/none') {
      healthy = true;
      break;
    }
    if (state.startsWith('exited')) {
      remote('docker logs sub2api --tail 40 2>&1', '读取失败日志');
      fail('容器启动后退出');
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  }
  if (!healthy) fail('容器 2 分钟内未达到 running/healthy');

  const self = remote('docker exec sub2api /app/sub2api -version 2>&1 | tail -1', '读取版本自报');
  const line = self.out.split(/\r?\n/).filter(Boolean).pop() || '';
  log('· 自报: ' + line);
  if (expectedVersion && !line.includes(expectedVersion)) {
    fail('容器自报版本不含 ' + expectedVersion + '，发布未生效');
  }

  const health = remote("curl -s -o /dev/null -w '%{http_code}' " + HEALTH_URL, '健康检查');
  const code = (health.out.match(/\d{3}/) || ['?'])[0];
  log('· ' + HEALTH_URL + ' -> ' + code);
  if (code !== '200') fail('健康检查返回 ' + code);
}

// -------------------------------------------------------------- rollback ----
function doRollback(target) {
  step('回滚到 sub2api:' + target);
  const exists = run('ssh -o BatchMode=yes ' + HOST + ' "docker image inspect sub2api:' + target + ' > /dev/null 2>&1 && echo yes"', {
    capture: true,
  });
  if (!exists.out.includes('yes')) fail('服务器上没有镜像 sub2api:' + target);

  const current = run('ssh -o BatchMode=yes ' + HOST + ' "docker inspect sub2api --format \'{{.Config.Image}}\'"', {
    capture: true,
  }).out.split(/\r?\n/).filter(Boolean).pop();
  log('· 当前 ' + current + ' -> ' + ('sub2api:' + target));

  switchImage(current, 'sub2api:' + target);
  if (!DRY) verify(target);
  log('');
  log('回滚完成。恢复上一版: node .agents/skills/sub2api-deploy/scripts/deploy.mjs --rollback ' + current.replace('sub2api:', ''));
}

// ------------------------------------------------------------------ main ----
log('sub2api 发布');
log('仓库: ' + REPO);
log('目标: ' + HOST + ' · ' + REMOTE_DIR);

if (ROLLBACK) {
  doRollback(ROLLBACK);
  process.exit(0);
}

const current = readVersion();
let version = current.text;
if (SET_VERSION) {
  if (!/^\d+\.\d+\.\d+$/.test(SET_VERSION)) fail('--version 必须是三段式，如 0.3.1');
  version = SET_VERSION;
} else if (BUMP) {
  version = bumpVersion(current, BUMP);
}
if (version !== current.text) {
  if (!DRY) writeFileSync(VERSION_FILE, version + '\n', 'utf8');
  log('');
  log('版本: ' + current.text + ' -> ' + version + (DRY ? '（dry-run，未写入）' : '（已写入 VERSION）'));
}

const pre = preflight();

if (!SKIP_CHECK) {
  step('本地检查（sub2api-local-ci）');
  must(
    'node "' + path.join(__dirname, '..', '..', 'sub2api-local-ci', 'scripts', 'check.mjs') + '" --only=backend,frontend',
    { timeout: 90 * 60 * 1000 },
    '本地检查未通过，已中止发布（可用 --skip-check 跳过，但不推荐）'
  );
}

const binary = buildBinary(version);
const remoteDir = upload(binary, version);
buildImage(pre.baseImage, version, remoteDir);
switchImage(pre.baseImage, 'sub2api:' + version);
if (!DRY) verify(version);

step('完成');
log('版本: ' + version);
log('镜像: sub2api:' + version + '（基线 ' + pre.baseImage + '）');
log('sha256: ' + binary.digest);
log('commit: ' + binary.commit);
if (NOTES) log('备注: ' + NOTES);
log('');
const rollbackTag = pre.baseImage.replace(/^sub2api:/, '');
log('回滚命令: node .agents/skills/sub2api-deploy/scripts/deploy.mjs --rollback ' + rollbackTag);
log('');
log('下一步: 提交并推送 VERSION 改动（' + current.text + ' -> ' + version + '）' +
  (DRY ? '（dry-run 未写入）' : '') + '，否则线上版本号与仓库不一致。');
