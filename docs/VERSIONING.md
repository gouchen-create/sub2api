# 版本号规则

本文件是 Sub2API（辰数）本家分支的版本号唯一约定。**只有三个数字**，不再有第四段序号、不再有英文短名后缀。

## 格式

```
MAJOR.MINOR.PATCH
```

例：`0.3.0`、`0.3.1`、`0.4.0`、`1.0.0`

- 全部是十进制数字，不带前导零
- 不带 `v` 前缀、不带 `-` 连字符、不带任何英文描述
- 版本说明写进 commit message 与部署记录，**不写进版本号**

## 三段各管什么

| 段位 | 什么时候 +1 | 典型场景 |
|---|---|---|
| **MAJOR** | 对外契约不兼容 | 公开 API 路径/字段删除或语义变化、鉴权模型改变、需要人工介入的不可逆数据库迁移、配置项不向后兼容 |
| **MINOR** | 新增能力，向下兼容 | 新功能、新页面、新渠道、行为增强、依赖大版本升级 |
| **PATCH** | 只修不增 | bug 修复、文案/样式调整、内部重构、依赖补丁升级、线上紧急热修 |

判定口诀：

1. 用户接入方式必须跟着改 → **MAJOR**
2. 多了以前没有的能力（且旧的照旧能用）→ **MINOR**
3. 只是把坏掉的东西修好 → **PATCH**

不得为了「显得工程严谨」而乱升 MAJOR；也不得把功能塞进 PATCH。

## 唯一真源

- 版本号写在 `backend/cmd/server/VERSION`（纯文本，一行 `X.Y.Z`）
- 构建时通过 ldflags 注入二进制：`-X main.Version=<VERSION>`
- 镜像 tag 直接等于版本号：`sub2api:0.3.0`
- 需要溯源时看二进制自报的 `-version` 输出（其中带 commit 短 sha 与构建时间），**不要**把 sha、日期、英文短名拼进版本号

## 与历史版本号的对照

| 旧版本号（已废弃规则） | 新版本号 |
|---|---|
| `0.2.9.57-plaza-minimax`（当前线上） | `0.3.0` —— 把这一批已上线功能收口为第一个三段式版本 |
| `0.2.9.58-xxx` 及以后 | 不再出现。修 bug → `0.3.1`；新功能 → `0.4.0` |

历史镜像 tag（`0.2.9.49` ~ `0.2.9.57`）保留不重命名，只作为回滚点存在。

## 发版动作

```bash
# 修 bug
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump patch

# 新功能
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump minor

# 不兼容变更
node .agents/skills/sub2api-deploy/scripts/deploy.mjs --bump major
```

脚本会自动改 `VERSION`、注入 ldflags、构建、上传、切容器、校验。版本号与 commit 的对应关系由部署记录与二进制自报信息保证。

## 可选：打 git tag

发版成功后可以给同一 commit 打不带前缀的 tag（与版本号字面量一致），便于日后 `git checkout 0.3.0` 复现：

```bash
git tag 0.3.0 && git push origin 0.3.0
```
