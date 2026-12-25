# AGENTS.md — 本仓库协作规则

> 适用于在本仓库内工作的 AI 代理与人类协作者。与全局 `~/.dsh/AGENTS.md` 冲突时，以本文件里更具体的条目为准。
> 当前定制线分支：`chenshuapi-v0.2.9`。

## 0. 四条硬规则

1. **推送前必须跑本地检查**（`sub2api-local-ci`），不通过不许推。
2. **上线只走 `sub2api-deploy` 技能**，不许手工拼 ssh/scp/docker 命令。
3. **版本号只有三段数字**（`MAJOR.MINOR.PATCH`），不带第四段、不带英文短名。
4. **线上容器不许手改**：compose/env/镜像都要经脚本或至少回写仓库留痕。

## 1. 技术栈与不可违反的约束

- 后端 Go（版本以 `backend/go.mod` 为准，当前 1.27.5）+ Ent/Gin；前端 Vue 3 + Vite + pnpm。
- **pnpm 必须是 9.x**：10/11 会改写 `pnpm-lock.yaml` 并丢弃 `package.json` 里的 `pnpm.overrides` 安全覆盖。
  本机用 `SUB2API_PNPM_HOME` 指向 pnpm 9 的 `node_modules\.bin`（例如 `C:\Users\1\.local-pnpm9\node_modules\.bin`）。
- 前端构建产物直接落到 `backend/internal/web/dist`，再由 `go:embed` 打进二进制；所以**二进制即前后端一体**，不要单独部署前端。

### 分支模型（不可违反）

- `main` = **上游 Wei-Shaw/sub2api 的镜像**，必须与官方仓库保持一致。**禁止**在 `main` 上提交任何本家改动（改文档、删 workflow、改脚本都不行），也**禁止**把 `chenshuapi-*` 合并回 `main`。
- 同步方向只有一个：上游 → `main` → 合并进 `chenshuapi-*`。所有定制（功能、技能、规则、版本号）都落在 `chenshuapi-*`。
- 因为 `main` 保持上游原样，`.github/workflows/*.yml` 在 `main` 上**依然存在**（本分支已删除）。每次从上游同步后需要在本分支**重新删一遍**：合并时它们会以 "deleted by us" 冲突形式回来，按删除处理。
- GitHub 的 Actions 列表读默认分支，所以页面上会一直显示这 5 个 workflow —— 属预期。若不想让它们运行，应在仓库设置里整体关闭 Actions，而不是去改 `main`。

## 2. 提交与推送（强制）

1. **任何 `git push` 之前必须跑**：
   ```bash
   node .agents/skills/sub2api-local-ci/scripts/check.mjs
   # 涉及依赖/安全/迁移/大改动时用全量：
   node .agents/skills/sub2api-local-ci/scripts/check.mjs --full
   ```
   检查不通过 → **不许推送**，也不许用 `--skip-check`、`git commit --no-verify` 之类手段绕过。
2. 只推当前分支：`git push origin <当前分支>`。**禁止** `--force`、禁止直接推 `main`。
3. 提交前确认 `git status` 与 `git diff --cached` 只包含本次相关文件；不要顺手重排无关文件。
4. 密钥红线：任何 API Key、Token、密码、`~/.ssh` 内容都不得进入代码、日志、文档、提交信息。

## 3. 上线（强制）

- **唯一入口**：
  ```bash
  node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump patch   # 修 bug
  node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump minor   # 新功能
  node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump major   # 不兼容变更
  node .agents/skills/sub2api-deploy/scripts/deploy.mjs --rollback <旧tag>
  ```
- 发布前必须满足：代码**已提交**（未提交会让二进制带 `vcs.modified=true`，线上无法溯源）、本地检查通过、服务器剩余磁盘 ≥ 6GB。
- 版本号规则见 [`docs/VERSIONING.md`](docs/VERSIONING.md)：唯一真源 `backend/cmd/server/VERSION`，镜像 tag 就等于版本号。
- **只重建 `sub2api` 一个服务**：`docker compose ... up -d --no-deps --force-recreate sub2api`。
  禁止 `docker compose down`、禁止整栈 `--force-recreate`（会连带重启 postgres/redis/caddy）。
- 历史镜像 tag 是回滚点，**禁止**随手 `docker rmi`。
- 服务器上 `compose.announce.yml` 里最后一个 `-f` 的 image 行生效（compose 后加载覆盖先加载）。

## 4. 数据库与迁移

- 迁移文件命名 `NNN_描述.sql`；已应用过的迁移**不能改内容**（`schema_migrations` 记录 checksum）。
- 本地集成测试依赖本机 PostgreSQL 5432 / Redis 6379；**不要**把测试指向生产。
- 需要人工介入的不可逆迁移，按 **MAJOR** 版本处理并在发布说明里写清步骤。

## 5. 已废弃的做法（不要再引入）

- **GitHub Actions / GHCR**：本分支已移除 `.github/workflows`（`main` 上仍保留，见分支模型）。检查在本地（`sub2api-local-ci`），构建在发布脚本里完成，不再产出 `ghcr.io/...` 镜像。
- **带第四段的版本号**（`0.2.9.57-plaza-minimax` 这种）：已废止，历史 tag 只作回滚点保留。
- **Python 版 audit 例外校验**（`tools/check_pnpm_audit_exceptions.py`）：已 Node 化进 `sub2api-local-ci`，例外数据仍在 `.github/audit-exceptions.yml`。

## 6. 常用命令速查

```bash
# 提交前
node .agents/skills/sub2api-local-ci/scripts/check.mjs
node .agents/skills/sub2api-local-ci/scripts/check.mjs --only=frontend   # 只跑前端
node .agents/skills/sub2api-local-ci/scripts/check.mjs --only=backend    # 只跑后端

# 发版演练（不碰服务器）
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump patch --dry-run

# make 包装
make check
```

## 7. 文档索引

- 开发环境、坑点：[`DEV_GUIDE.md`](DEV_GUIDE.md)
- 版本号规则：[`docs/VERSIONING.md`](docs/VERSIONING.md)
- 本地检查技能：[`.agents/skills/sub2api-local-ci/SKILL.md`](.agents/skills/sub2api-local-ci/SKILL.md)
- 发布技能：[`.agents/skills/sub2api-deploy/SKILL.md`](.agents/skills/sub2api-deploy/SKILL.md)
