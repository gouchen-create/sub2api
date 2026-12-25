---
name: sub2api-deploy
description: Build and ship Sub2API to the production server through the chenshu-prod SSH alias — bump or set a three-part version, compile the linux binary with the embedded frontend, upload it, build an incremental container image on the server, switch the compose image tag, then verify version and /health with a rollback point. Use when the user asks to 发布/上线/部署/deploy/更新线上, prepare a release, or roll back a bad release.
---

# sub2api 生产发布

本仓库的发布是**手工链路**，不经过 GitHub Actions（workflow 已移除）。本技能把它固化成可复现、可从任意一台装了 Node 的机器执行的流程。

## 一、流程长什么样

```
本地: pnpm build(前端) -> go build(linux 二进制，前端 embed 在里面)
   | scp
服务器 /opt/sub2api/builds/hotfix-<版本>/sub2api
   | 服务器上 3 行 Dockerfile: FROM 现役镜像 + COPY 新二进制
docker build -t sub2api:<版本>
   | 备份 compose -> 改 image 行 -> up -d --force-recreate sub2api
校验: 容器 -version 自报版本 + https://chenshuapi.com/health
```

为什么不在服务器上从源码全量构建：那台机器**没有 Go**，且 docker build 拉 Docker Hub 基础镜像长期超时（历史日志 `builds/build-0.2.9.49.log`）。所以现状是「本地编译、上传二进制、服务器薄薄叠一层镜像」，也是 0.2.9.50 起的既有做法。

## 二、用法

```bash
# 修 bug 发版：0.3.0 -> 0.3.1
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump patch

# 新功能发版：0.3.1 -> 0.4.0
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump minor

# 不兼容变更：0.4.0 -> 1.0.0
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump major

# 指定版本（不 bump）
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --version 0.5.2

# 只演练，不碰服务器
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump patch --dry-run

# 跳过本地检查（不推荐）
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump patch --skip-check

# 回滚到历史镜像
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --rollback 0.3.0
```

## 三、脚本会做什么（顺序）

1. **版本**：读 `backend/cmd/server/VERSION`（三段式，规则见 [docs/VERSIONING.md](../../../docs/VERSIONING.md)），按 `--bump` 计算新版本并写回文件。
2. **预检**：pnpm 必须 9.x、go 可用、ssh 别名可达、服务器磁盘余量 >= 6GB、当前线上镜像 tag 已知、分支与工作区状态（脏工作区会告警，因为线上产物将无法用 commit 溯源）。
3. **本地检查**：默认调用 `sub2api-local-ci` 的 backend + frontend 组（`--skip-check` 可跳过）。检查不过直接中止，不会上传任何东西。
4. **构建**：前端 `pnpm build`（产物落 `backend/internal/web/dist`），后端 `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath`，ldflags 注入 `main.Version / main.Commit / main.Date`。
5. **上传**：`scp` 到 `/opt/sub2api/builds/hotfix-<版本>/sub2api`，本地与远端各算一次 sha256 比对。
6. **造镜像**：远端生成 3 行 Dockerfile（`FROM <现役镜像>` + `COPY` 新二进制，属主权限对齐 `sub2api:sub2api` / 0755），`docker build -t sub2api:<版本> .`。
7. **切换**：备份 `compose.announce.yml` → 改 `image:` 行 → `docker compose -f docker-compose.local.yml -f compose.caddy.yml -f compose.hotfix.yml -f compose.announce.yml up -d --no-deps --force-recreate sub2api`。
8. **校验**：轮询容器健康（最长 2 分钟）→ `/app/sub2api -version` 必须自报新版本 → `/health` 必须 200。
9. **收尾**：打印回滚命令、镜像 tag、sha256。发布成功后再提交/推送 `VERSION` 的改动。

任何一步失败，脚本**立即停止**并原样打印失败的那条远端命令，不会留下「半切换」状态（镜像已建好但 compose 未改时，恢复只需改回 image 行）。

## 四、前置条件

| 依赖 | 说明 |
|---|---|
| SSH 别名 | 默认 `chenshu-prod`（见 `~/.ssh/config`），可用 `SUB2API_SSH_HOST` 覆盖。不要在脚本或文档里写 IP 与私钥路径 |
| 服务器路径 | `/opt/sub2api`，可用 `SUB2API_REMOTE_DIR` 覆盖 |
| 健康检查 | `https://chenshuapi.com/health`，可用 `SUB2API_HEALTH_URL` 覆盖 |
| pnpm | 9.x（同 local-ci 的要求，见 `SUB2API_PNPM_HOME`） |
| Go | 与 `backend/go.mod` 一致（1.27.5） |

## 五、注意

- **不要**用 `docker compose down` 或整栈 `--force-recreate`：会连带重启 postgres/redis/caddy。只 `--no-deps` 重建 `sub2api` 一个服务。
- 每次发版会新增一个镜像层（约 0.2~0.5GB）。服务器磁盘 49G，剩余低于 6GB 脚本会拒绝发布；清理用 `/opt/sub2api/cleanup-space.sh`。
- 历史镜像保留作回滚点，**不要**随手 `docker rmi`。
- 线上是 `/opt/sub2api/compose.announce.yml` 里最后 `-f` 的 image 行生效（compose 后加载覆盖先加载）。
- 发布前先把改动提交到分支，否则二进制里 `vcs.modified=true`，和历史上 0.2.9.57 一样无法溯源。
