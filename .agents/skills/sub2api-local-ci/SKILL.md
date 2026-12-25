---
name: sub2api-local-ci
description: Run this repository's pre-merge checks locally instead of GitHub Actions — pnpm 9 guard, deploy shell script syntax, Go build/vet/unit/integration tests, frontend eslint/typecheck/critical vitest, golangci-lint, govulncheck/gosec and pnpm audit with exception handling. Use before committing or deploying Sub2API changes, when the user asks to "跑检查/本地 CI/提交前验证", or when a GitHub workflow used to catch a class of error.
---

# sub2api 本地 CI

原 GitHub Actions（`backend-ci.yml` / `security-scan.yml`）已移除，检查项全部收敛到本技能。所有命令在**仓库根目录**执行，脚本自己解析仓库根。

## 什么时候必须跑

- 提交前、推送前
- 部署前（`sub2api-deploy` 会调用它，除非显式 `--skip-check`）
- 改动了 `backend/`、`frontend/`、`deploy/`、`package.json`、`go.mod`、`pnpm-lock.yaml`

## 用法

```bash
# 默认：preflight + 后端(构建/vet/单元测试) + 前端(lint/typecheck/关键用例)
node .agents/skills/sub2api-local-ci/scripts/check.mjs

# 加跑安全扫描（govulncheck + pnpm audit，需要联网）
node .agents/skills/sub2api-local-ci/scripts/check.mjs --security

# 加跑后端集成测试（需要本机 PostgreSQL 5432 与 Redis 6379）
node .agents/skills/sub2api-local-ci/scripts/check.mjs --integration

# 加跑 golangci-lint（较慢，30m 上限）
node .agents/skills/sub2api-local-ci/scripts/check.mjs --lint

# 只跑某一组：preflight|shell|backend|frontend|lint|security
node .agents/skills/sub2api-local-ci/scripts/check.mjs --only=frontend

# 全量（发版前或大改动）
node .agents/skills/sub2api-local-ci/scripts/check.mjs --full
```

`--full` = 默认项 + `--lint` + `--security` + `--integration`。

## 前置条件（脚本会检查并明确指出缺哪个）

| 依赖 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 20 | 前端构建与 vitest |
| pnpm | **9.x** | 10/11 会改写 `pnpm-lock.yaml`、丢掉 `pnpm.overrides` 安全覆盖，脚本会直接拒绝 |
| Go | 与 `backend/go.mod` 一致（1.27.5） | 低版本会自动下载工具链，但建议对齐 |
| bash（可选） | Git Bash | 用于 `bash -n` 检查 deploy 脚本；没有则跳过该组 |
| govulncheck / golangci-lint（可选） | — | 没装则该项标记 SKIP，不算失败 |

pnpm 不是 9 时，脚本会打印修复提示。最省事的办法是准备一份 pnpm 9 的 `.bin` 目录并前置到 `PATH`：

```powershell
$env:PATH = '<pnpm9 的 node_modules\.bin>;' + $env:PATH
```

也可以设置 `SUB2API_PNPM_HOME`（指向 pnpm9 的 `node_modules\.bin`），脚本会自动前置，不必每次改 PATH。

## 检查项清单（与旧 workflow 一一对应）

| 组 | 项目 | 来自 |
|---|---|---|
| preflight | node / pnpm9 / go / VERSION 三段格式 / 工作区是否干净 | 新增护栏 |
| shell | `bash -n` 检查 `deploy/apple-container.sh` 等 6 个脚本 + 执行 5 个 deploy 自测脚本 | `backend-ci.yml` 的 shell job |
| backend | `go build ./...`、`go vet ./...`、`go test -tags=unit ./...` | `backend-ci.yml` test job |
| backend（可选） | `go test -tags=integration ./...` | `backend-ci.yml` test job |
| frontend | `pnpm lint:check`、`pnpm typecheck`、关键 vitest（清单取自根 `Makefile` 的 `FRONTEND_CRITICAL_VITEST`） | `backend-ci.yml` frontend job |
| lint | `golangci-lint run --timeout=30m ./...` | `backend-ci.yml` golangci-lint job |
| security | `govulncheck ./...`、`pnpm audit --prod --audit-level=high` + 例外清单校验 | `security-scan.yml` |

pnpm audit 的例外清单仍在 `.github/audit-exceptions.yml`；例外一旦过期（`expires_on` 早于今天）脚本判定为 **FAIL**，逼着人去续期或修掉，不会静默放行。

## 失败时怎么读

脚本按组顺序执行，**不中断**：一组的失败不会掩盖后面的问题，最后统一打印汇总表与失败项列表，退出码为 1。

- 只看某组：`--only=backend`
- 排查单个用例：`cd backend && go test -tags=unit -run TestXxx ./internal/service`
- 前端单文件：`cd frontend && pnpm exec vitest run src/xxx/__tests__/foo.spec.ts`

## 注意

- 集成测试会连本机数据库，别在连生产配置的环境里跑。
- `--security` 需要联网拉 advisory 数据。
- 本技能只读代码、只跑检查，不改任何文件（`audit.json` 会写到 `frontend/audit.json`，已被 gitignore）。
