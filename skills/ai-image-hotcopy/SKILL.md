---
name: ai-image-hotcopy
description: Generate Ozon/Wildberries e-commerce product images by copying a competitor's layout ("爆款复刻" hot-copy) or from a plain prompt, using the Chenshu (辰数 / Sub2API) image gateway. Use when the user asks to 爆款复刻, 复刻同行主图, 套图, 电商改图, product main-image generation for Ozon, or wants an MCP tool that turns a product photo plus reference images into finished marketplace images.
---

# 电商改图 · 爆款复刻

把「同行的一张爆款图 + 自己的一张商品图」变成「同样版式、但商品和文案都是我们自己的」成品图。
**一张参考图 = 一张脚本 = 一张出图**，张数由你放进去的参考图数量决定。

> 这个技能就是平台网页版「电商改图 → 爆款复刻」的**命令行 + MCP 版本**，
> 走的是同一个网关、同一套提示词（提示词文件是网页版的逐字副本，见文末「文件结构」）。

## 零、三种玩法（先选对）

| 玩法 | 输入 | 出来什么 | 什么时候用 |
|---|---|---|---|
| **爆款复刻** `generate_product_images` | 你的商品图 + **同行的参考图** | 一张参考图 → 一张成品（版式照抄） | 想抄同行的版式 |
| **套图** `generate_product_suite` | 你的商品图 + 商品名（+3 条卖点） | **固定 8 张一套**（主图/痛点/模特/生活/细节×3/尺寸） | 新商品要从零做一整套 |
| **文生图** `generate_image_from_text` | 一句话 | 想象图（**不是你的商品**） | 找灵感 / 做背景素材 |

命令行同名子命令：`hotcopy suite …`、`hotcopy text --prompt "…"`

---

## 零点五、自带 Agent（模型也走中转站的密钥）

除了"在 Codex 里当工具用"，技能包自己还带一个**小助手**：**它就是模型 + 这套工具**，
模型走的是**同一个中转站、同一把密钥**，不需要装 Codex。

```bash
cd <技能目录>
# 问一句就退出
node --experimental-strip-types bin/hotcopy.ts agent "把这个商品按同行那张图复刻一下：商品 D:/图/a.jpg，参考图 D:/图/b.jpg，输出到 D:/出图"

# 交互式（会记住上下文，可以连着聊）
node --experimental-strip-types bin/hotcopy.ts agent
```

| 参数 | 默认 | 说明 |
|---|---|---|
| `--model` | `gpt-5.6-sol` | 用哪个模型（这把钥匙上支持工具调用的） |
| `--effort` | `low` | 思考强度。**实测：high 52 秒 vs low 3 秒**，Agent 只是选工具+传参，low 就够 |
| `--steps` | `8` | 最多来回几步 |

它和 MCP 用**同一份工具定义**（`lib/tools.ts`），不会各写一套；
系统提示词里写死了这套纪律（多组用 pairs 一次传完 / 图片用直链 / 尺寸不许照抄 / 先自检）。

> 实测：一句话让它"复刻一张"，它自己先自检、再出图、最后只回一行结论 + 图片地址，**160 秒**。

### 它会**记住自己犯的错，下一轮自动避免**

每一轮结束，代码会用**规则**判定"这轮是不是做错了"（不额外调模型、不花钱）：

| 判据 | 记成什么教训 |
|---|---|
| 复刻工具被调了多次、每次只带 1 组 | **多组没一次传完 → 下次用 pairs 一次传** |
| 同一个工具被调 3 次以上 | 同一个工具反复调用 |
| 工具返回里有"缺少/必须给" | 参数没给全就被调用 |
| 工具返回里有 ✗ / 工具失败 | 工具执行失败（附 403/400/大图 三种对策） |
| 用户下一句说"不对/还是不行/重新" | 上一轮结果被否了 |

记下来之后，**下一轮的系统提示词里会多出一段**：

```
【你已经踩过这些坑，务必避免】
- 把"多组"拆成了多次调用（见过 1 次）→ 多组一定要用 pairs=[{product,reference},…] 一次传完
```

看 / 清：`bin/hotcopy.ts lessons`（agent 类的也在这里，`--reset` 全清）。
网关层的错（模型不在分组、分组没开生图…）走的是**另一套**，见「二点七 教训库」。

---

## 零点六、选模型（界面上一改就行）

网页界面顶部有三个下拉：**对话模型 / 生图模型 / 视觉模型**，改完**自动保存**到
`~/.chenshu-image/ui-settings.json`，下次打开还是这套。

| 三个模型 | 干什么 | 默认 | 能不能换 |
|---|---|---|---|
| **对话模型** | Agent 选工具、说话 | `gpt-5.6-sol` | 能换，但**必须支持工具调用** |
| **生图模型** | 真正出图 | `gpt-image-2` | 能换（gpt-image-1 / 1.5 / 2 / 2.5-flare / 2.5-sunburst） |
| **视觉模型** | 拆解参考图、看尺寸 | `gemini-3.7-flash` | 能换；**它不一定出现在 /v1/models 里，所以是手填框** |

> 下拉里的清单是**实时从网关 `/v1/models` 拉的** —— 你那个渠道能开哪些模型，它就列哪些。
>
> ⚠️ 实测（2026-11-16，主人那个"全模型"渠道）：
> | 模型 | 能不能调工具 |
> |---|---|
> | `gpt-5.6-sol` / `gpt-6.1-sol` / `gpt-6.1-terra` | ✅ 能 |
> | `gpt-5.4-mini` | ❌ 不能（当对话模型会"光说话不调工具"） |
>
> 命令行也能指定：`--model` / `--image-model` / `--vision-model`，
> 或写进 `credentials.json`（`agentModel / imageModel / visionModel`），
> 或环境变量 `SUB2API_AGENT_MODEL / SUB2API_IMAGE_MODEL / SUB2API_VISION_MODEL`。

---

## 一、什么时候用它

| 场景 | 用不用 |
|---|---|
| 拿到同行爆款图，想换成自己的商品，保留它的排版和文案位置 | ✅ 用 |
| 只想按一句话描述画一张商品图（没有参考图） | ✅ 直接调 `/v1/images/generations`（见第五节） |
| 想把「给商品做一套 Ozon 图」接进 codex / CC Switch 这类客户端 | ✅ 用 MCP 工具（见第六节） |
| 平台上批量出图（几十张、要排队看进度） | ❌ 用平台网页版，命令行是「一单一结」 |

## 二、开始之前要准备什么

| 东西 | 说明 |
|---|---|
| **密钥** | **默认不用填**：技能直接复用 **codex 自己的凭据**（`~/.codex/config.toml` 的站点 + `~/.codex/auth.json` 的 key）。 |
| **生图能力** | 那把 key 所在的**分组必须打开「允许生图」**，否则报 403 `Image generation is not enabled for this group` |
| **看图能力** | 拆解参考图要调**能接受图片输入**的模型。codex 用的分组常常是纯文本（图片会 400），这时要么给分组挂视觉渠道，要么配一把备用视觉密钥 |

**主钥匙缺能力时怎么办（自动回退）**：技能会按「主钥匙 → 备用钥匙」依次试，
并在日志里说明"改用备用钥匙"。备用钥匙只从环境变量取：

```bash
export SUB2API_FALLBACK_IMAGE_KEY=sk-xxxx    # 生图分组的一把
export SUB2API_FALLBACK_VISION_KEY=sk-yyyy   # 能看图的模型那一把
export SUB2API_VISION_MODEL=gemini-3.7-flash   # 备用视觉钥匙对应的模型名
```

> 想**只用 codex 那一把钥匙**？让平台给该分组开通「允许生图」并挂上支持图片输入的渠道，
> 然后把上面三个环境变量删掉即可 —— 代码本来就是"优先 codex 的钥匙"。
| **自己的商品图** | 1 张。要清晰、商品完整；这一张决定成品里商品长什么样 |
| **同行的参考图** | 1~N 张。**每一张都会出一张图**，顺序就是出图顺序 |

密钥放在环境变量里，不要写进命令历史：

```bash
export SUB2API_IMAGE_KEY=sk-xxxx      # 生图密钥
export SUB2API_VISION_KEY=sk-yyyy     # 视觉密钥（可省）
export SUB2API_BASE_URL=https://chenshuapi.com
```

## 二点五、越用越顺：记忆 / 历史 / 模板

同一个东西第二次做，不该再问一遍。技能把三件事记在 `~/.chenshu-image/`（**永不存密钥**）：

| 记忆 | 存什么 | 怎么用 |
|---|---|---|
| **档案 profile** | 商品图、尺寸、品牌、模型、输出目录、常用参考图 | `--save-profile 椅子` 存；下次 `--profile 椅子` 一句话带过 |
| **历史 history.jsonl** | 每次跑的时间、张数、成功数、出图地址、报告路径 | `node bin/hotcopy.ts history --last 5` |
| **模板 template** | **上次真正发给模型的那版提示词** | `--save-template 椅子主图` 存；`--template 椅子主图` 直接出图，**跳过拆解**（省 40 秒左右） |

典型第二次长这样：

```bash
node --experimental-strip-types bin/hotcopy.ts --profile 椅子 --ref 新同行图.png
node --experimental-strip-types bin/hotcopy.ts reuse 椅子主图      # 用上次的脚本再来一张
```

> 在 codex 里就是一句话：**「用上次那把椅子，把这张新参考图复刻一下」**。

---

## 二点七、教训库：错误会被记住，下次自动绕开

同一个坑不该踩第二次。出错的**形状是固定的**，所以能"见过一次就记住"，
下次**直接走对的那条路**，不再先失败一次、白等 20~30 秒。

存在 `~/.chenshu-image/lessons.json`（只存错误形状 / 人话原因 / 规避动作；
密钥只存前 8 位哈希，**绝不存原文**）。已经能自动处理的几类：

| 错误 | 第一次 | 第二次 |
|---|---|---|
| 404 模型不在分组里 | 自动换下一个候选模型并成功，**记下来** | **直接跳过**那个模型（网关根本收不到这次请求） |
| 400 分组不接受图片输入 | 自动换一把能看图的钥匙 | 按上次学到的顺序，优先用能用的那把 |
| 403 分组没开「允许生图」 | 自动换一把生图钥匙 | 同上 |
| 5xx / 网络抖动 | **自动重试一次** | 一样 |
| 请求体过大被网关掐断 | 发请求**前**就算出体积并警告；失败后记成教训 | 一开跑就先提醒"上次这类大图被掐断过 → 改用直链" |

看 / 清：

```bash
node --experimental-strip-types bin/hotcopy.ts lessons                # 看学到了什么
node --experimental-strip-types bin/hotcopy.ts lessons --forget <id>  # 忘掉某一条，让它下轮重新试
node --experimental-strip-types bin/hotcopy.ts lessons --reset        # 全清
```

> 日志里会直说用了哪条教训，例如：
> `模型 bad-model 用不了（这个模型在这个分组里没有可用账号），试下一个候选；已记住，下次跳过`

---

## 二点八、怎么跑得最快（2026-11-14 实测）

> **核心一句：一次调用把多张参考图都传进去，别一张一张调。**

从 2026-11-14 起流程改成**流水线**：一张参考图 = 一个任务（拆解 → 成卡 → 出图），
同时跑 `concurrency` 个，**拆解和出图叠着跑**（以前是"先全拆完，再开始出图"，两段时间首尾相接）。

| 做法 | 10 组的大概耗时 |
|---|---|
| **一次调用传 10 张参考图**（并发 3） | **约 4~6 分钟** ← 推荐 |
| 同上，并发拉到 6 | 约 3~4 分钟（上游容易 503） |
| 分 10 次调用（每次 1 张） | **约 23 分钟** ← 别这么干 |
| 第二次跑同一批（`from_template` 跳过拆解） | 再快约 30% |

实测：**2 张参考图、一次调用、并发 2 → 107 秒**（2/2 成功）。

### ⚠️ 第二种情况：「两个一组」的多组替换 —— 必须用 `pairs` 一次传完

如果你的用法是 **N 组、每组各有自己的商品图和参考图**（"两个一组，后面的替换前面的"），
**不要一组调一次工具**。每次 MCP 往返都要等**整批跑完**才算完，
所以"9 组分 9 次调用"和"9 组一次调用"能差好几倍。

```json
generate_product_images({
  pairs: [
    { product: "D:/图/我的商品1.jpg", reference: "D:/图/同行1.jpg", title: "组1" },
    { product: "D:/图/我的商品2.jpg", reference: "D:/图/同行2.jpg", title: "组2" }
  ],
  concurrency: 8,
  out_dir: "D:/图/出图"
})
```

- `pairs` 里每组自带 `product` + `reference`（可选 `product_size` / `title`）
- 一次调用传完 **所有** 组；`concurrency` 控制同时跑几组（**默认 8**；实测 8 路比 3 路快 2.4 倍）
- 结果会按 `group-01/`、`group-02/` … 分开落盘，并逐组报出图片地址

另外三条：
1. **图片尽量给 http 直链**（本地大图塞进请求体超过 ~0.9MB 会被网关掐断，要等 30 秒才报错）
2. **拆解走的是 Gemini 那条线**，上游抖的时候会慢甚至超时 —— 现在超时会**自动重试一次**
3. 出图本身单张 28~120 秒，**取决于上游模型**，我们改不了

---

## 二点九、看尺寸：拆解时会连"图上的商品尺寸"一起读出来

> 主人 2026-11-14 要求：**看原图的时候要看图上有没有对应商品的尺寸。**

为什么必须单独加这一条：拆解提示词只让它抄版式，而规格数字常常藏在大标题、角标、卖点胶囊、图注里，
模型不会主动列出来 —— 结果成品里带出**竞品的规格**（垫枕尺寸、耳机线长、绿植高度都真实发生过），
买家看到的参数是别人家的。

**现在拆解时会多做两件事：**

1. **把图上的规格抄出来** → 单独放进报告的 `referenceSpecs`，日志里也会提醒：
   `⚠️ 参考图上读到这些规格：160 см высота`
2. **给模型下"尺寸硬规则"**（追加在每张卡的提示词里）：
   - **你给了真实尺寸**（`--product-size` / `product_size`）→
     `Use ONLY our real dimension: "高150厘米". The reference image contains these figures — … — NONE of them may appear.`
   - **你没给** → 参考图上的那些数字**一个都不许出现**（位置照留，但不要写数字）；也不许自己编

**另外，参考图上的"带单位测量值"会被抹成占位符**（范围很窄，只认测量值）：

| 原文 | 处理后 |
|---|---|
| `высота 160 см` | `высота ___ см` |
| `23×18,5×3,3 см` | `___×___×___ см` |
| `гарантия 12 месяцев`（保修 12 个月，不是尺寸） | **原样保留**（不会被误伤） |

> 主图、生活场景图这类「非尺寸图」现在也会抹 —— 以前只抹尺寸图，所以绿植角标上的 `160 см` 被原样抄进过成品。

### 自检有缓存：同一天不重复测（实测 61.8 秒 → 0.3 秒）

自检要真调两次模型（文本 + 看图），**20~60 秒**；可同一台机器同一天结果基本不变。所以：

- 结果缓存在 `~/.chenshu-image/capability-cache.json`（**默认 6 小时**），命中时结论会标注 `（来自缓存 02:26）`
- 要强制重测：`doctor --force`（换了钥匙、改了分组、出了怪问题就用它）
- ⚠️ **瞬时失败不写缓存**：上游抖（超时/5xx/fetch failed）导致的失败是临时的，
  缓存 6 小时会把"其实能用"冻成"不能用" → 这种情况**不写缓存**，下次自动重测

---

## 三、三步流程（这就是提示词模板在做的事）

```
① 拆解   参考图 + 我们的商品图 → 视觉模型 → 分块版式 + 改写好的俄语文案
② 成卡   一个版式 → 一张脚本（顺序 / 位置 / 占比 / 字号层级全部照抄）
③ 出图   脚本 + [这张参考图, 我们的商品图] → 生图模型 → 成品图
```

拆解时**两张图一起送**，并且提示词里写死顺序（第 1 张 = 版式参考，第 2 张 = 我们的商品），
否则模型分不清「该抄谁、该换谁」。出图时同样把这两张图再送一次 —— 只给文字版式描述，
模型会重画商品，必然走形。

### 拆解会判断「这张参考图是怎么展示商品的」

| `shot` | 意思 | 出图时的规矩 |
|---|---|---|
| `full` | 整件商品在画面里 | 商品必须完整入镜，四周留 8-10% 安全边距 |
| `detail` | 只有一块局部（材质 / 接缝 / 结构） | **不要求**完整入镜，照着这块做微距 |
| `use` | 商品正在被使用（人/动物/动作） | 要有使用动作，背景以参考图为主 |
| `scale` | 尺寸图（线条、箭头、数字） | 照参考图排尺寸，但**数字必须换成我们的真实尺寸**（参考图的数字先被抹掉） |
| `set` | 套装 / 多件组合 | 照参考图的组合关系 |

另外两个布尔决定「要不要完整入镜」和「背景换不换色」：`product_cropped`（商品被裁掉没有）
和 `bg_is_photo` / `bg_has_competitor_product`（背景是实景照片 / 背景里出现竞品商品本身）。

### 每张成品都带的硬规则

- 商品一致性：形状、颜色、材质、logo、比例、**在画面里的占比**都不许改，只许换背景 / 排版 / 文字；
  外轮廓（`silhouette`）和结构清单（`structure_lock`）写死，**不许增删部件**
- 文案：一律俄语；**图上一个汉字都不许有**（提示词末尾会再压一遍这条）
- 竞品信息：参考图上的品牌 / logo / 水印 / 商品上的印字 / 吊牌，逐条列进 `forbidden_marks`，一律清掉
- 配色：文字和图形取**我们自己商品的主色**（深/中/浅三个色值由代码算好写进提示词），最多 3 色

## 四、快速开始（命令行）

> 需要 Node ≥ 22.6（要能直接跑 `.ts`）。Node 23.6 以后类型擦除已是默认行为，
> 可以把 `--experimental-strip-types` 省掉。除 MCP SDK 外没有别的依赖。

```bash
cd skills/ai-image-hotcopy

# 两张参考图 → 出两张图。图片和 run.json 落到输出目录
node --experimental-strip-types bin/hotcopy.ts \
  --product ./我的商品.png \
  --ref ./同行爆款1.png \
  --ref ./同行爆款2.png \
  --product-size "高 120 厘米" \
  --out ./out
```

**第一步永远先自检**（看清楚这把钥匙到底能干什么，比出图失败后再猜快得多）：

```bash
node --experimental-strip-types bin/hotcopy.ts doctor              # 只查文本 + 看图，不花钱
node --experimental-strip-types bin/hotcopy.ts doctor --probe-image # 连生图也真试一次（会花一点点钱）
```

先不花钱地看一眼脚本长什么样（只拆解 + 成卡，不出图）：

```bash
node --experimental-strip-types bin/hotcopy.ts --product ./我的商品.png --ref ./同行1.png --dry-run --json
```

参考图也可以直接给网址（用网址时，拆解那一步把链接原样交给上游去下载）：

```bash
node --experimental-strip-types bin/hotcopy.ts \
  --product "https://img.chenshuapi.com/.../mine.png" \
  --ref "https://example.com/competitor.jpg"
```

### 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `--product <路径/网址>` | 必填 | 我们的商品图，可多次（只第 1 张参与出图） |
| `--ref <路径/网址>` | 必填 | 同行参考图，可多次；**顺序 = 出图顺序** |
| `--brand <名字>` | 空 | 成品上要印的品牌；留空用视觉模型从商品图读到的 |
| `--product-size "<尺寸>"` | 空 | 真实尺寸，例 `高 120 厘米`。**填了 = 成品只许用这个尺寸**；不填 = 参考图上的规格数字一个都不许出现。尺寸图/使用图不填容易画小 |
| `--market` / `--language` | `ozon` / `ru` | 目标市场与文案语言；当前模板只实现 Ozon + 俄语，传别的会提醒但仍按 Ozon 出 |
| `--model` | `gpt-image-2` | 生图模型（平台分组里配了哪几个就用哪几个） |
| `--vision-model` | `gemini-3.7-flash` | 拆解用的视觉模型。**必须是你那把密钥分组里真有的模型**，查法见第八节。（网页版默认写的 `gemini-3.5-flash` 在有些分组里没有，所以默认用实测更稳的 `gemini-3.7-flash`；不可用时会自动试下一个候选并记住） |
| `--size` | `1200x1600` | 出图尺寸（3:4 竖版） |
| `--per-card` | `1` | 每张卡出几张。脚本本身就是不同画面，多出只会成倍花钱 |
| `--concurrency` | `8` | 同时跑几组（每组 = 拆解 + 出图）。实测：3 路 40.3 秒/张 → **8 路 17.1 秒/张**；`1`=最稳最慢；`12`=更快但更容易被上游限流（上限 12） |
| `--out <目录>` | 系统临时目录 | 输出目录（每个 run 一个时间戳子目录） |
| `--no-lock` | 锁定开着 | 关掉商品一致性锁定（一般不要关） |
| `--dry-run` | 关 | 只拆解 + 成卡，不出图 |
| `--json` | 关 | 结果以 JSON 打到 stdout（图片仍落盘） |
| `--profile <名字>` | 空 | 套用档案（命令行上明确给过的参数优先） |
| `--save-profile <名字>` | 空 | 这次跑完把设置存成档案 |
| `--template <名字>` | 空 | 套用模板：**跳过拆解**直接出图 |
| `--save-template <名字>` | 空 | 这次跑完把脚本（含最终提示词）存成模板 |

子命令：`doctor [--probe-image]`｜`profiles [show/rm 名字]`｜`templates`｜`history [--last N]`｜`lessons [--forget <id>|--reset]`｜`reuse <序号|模板名>`

### 产物

```
<out>/<时间戳>/
├── run.json                # 完整报告：拆解结果、每张卡的提示词、图片地址、失败原因
├── card-01/01.png          # 第 1 张成品图
└── card-02/01.png          # 第 2 张成品图
```

`run.json` 里刻意留了 `prompt`：出图不对时，先看看到底给模型发了什么，再谈改提示词。

## 五、没有参考图时（纯文生图 / 套图）

参考图是爆款复刻的前提；只想按一句话出图时，直接用网关接口即可：

```bash
curl -sS "$SUB2API_BASE_URL/v1/images/generations" \
  -H "Authorization: Bearer $SUB2API_IMAGE_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-image-2","prompt":"<英文提示词>","n":1,"size":"1200x1600","response_format":"url"}'
```

平台网页版的「套图」（8 张固定脚本）提示词在 `frontend/src/api/aiImagePrompts.ts` 的
`buildOzonScript()`；本技能包一期只做了爆款复刻，套图还没搬过来。

## 六、MCP 工具（给 codex / CC Switch 用）

```bash
cd skills/ai-image-hotcopy
npm install          # 只装 MCP SDK，装在技能目录里，不碰仓库其它依赖
```

在 MCP 客户端里加一段（codex 的 `config.toml` / Claude 的 `mcpServers`）：

```json
{
  "mcpServers": {
    "chenshu-image": {
      "command": "node",
      "args": [
        "--experimental-strip-types",
        "--disable-warning=ExperimentalWarning",
        "<技能目录>/mcp/server.ts"
      ],
      "env": {
        "SUB2API_OUT_DIR": "D:/图片/出图",
        "SUB2API_VISION_MODEL": "gemini-3.7-flash",
        "SUB2API_FALLBACK_IMAGE_KEY": "sk-xxxx",
        "SUB2API_FALLBACK_VISION_KEY": "sk-yyyy"
      }
    }
  }
}
```

暴露两个工具：

| 工具 | 参数 | 干什么 |
|---|---|---|
| `generate_product_images` | `product_images`、`reference_images`、`market`、`language`、`count`、`brand`、`product_size`、`model`、`size`、`out_dir` | 跑完拆解 + 出图，返回每张图的地址和落盘路径 |
| `generate_product_suite` | 商品图 + 商品名 + 3 条卖点 | **套图**：按固定 8 张脚本出一整套（不用同行图） |
| `generate_image_from_text` | 提示词 | **文生图**：一句话直接出图（没有商品一致性） |
| `check_balance` | 无 | 查这把密钥的额度 / 余额 / 用量 |
| `pairs`（`generate_product_images` 的参数） | 数组 | **一批组**：每组自带商品图+参考图。一次传完所有组，别一组调一次 |
| `list_history` | `limit` | 列最近出图记录（时间/尺寸/成功数/图片地址）——回答"上次那把椅子出的图在哪" |
| `check_capabilities` | `probe_image`（可选） | 自检：文本 / 看图 / 生图 三项哪些可用，缺的该去哪儿开 |

**在客户端里可以这样说**：
> 用 chenshu-image 的 generate_product_images，商品图是 D:/pics/mine.png，
> 参考图是 D:/pics/ref1.png 和 ref2.png，帮我把这两张复刻出来

## 七、怎么算做对了（现象级验收）

1. `--dry-run --json` 跑一次：`run.json` 里 `cards` 的条数**等于参考图张数**，每张卡的
   `prompt` 里能读到「照抄第 N 张参考图的版式」和俄语文案 → 拆解和成卡是对的
2. 正式跑一次：输出目录里 `card-01/01.png` … 每张都能打开，**张数 = 参考图张数**
3. 打开成品图逐张对：
   - 商品是不是**同一件**（形状 / 颜色 / 材质 / 占比）
   - 版面分区的位置和参考图对得上吗
   - 图上有没有汉字（一个都不该有）、有没有残留竞品品牌 / 水印
4. MCP：客户端里 `tools/list` 能看到两个工具；调 `check_balance` 能回出余额
   → 说明配置和鉴权都通

## 八、常见错误

| 现象 | 原因 | 怎么办 |
|---|---|---|
| 403 `Image generation is not enabled for this group` | 该密钥所属分组没开「允许生图」 | 后台分组设置里打开，或配 `SUB2API_FALLBACK_IMAGE_KEY` |
| 400「请求参数不正确」且带图片 | 该分组**不接受图片输入** | 配一把能看图的备用钥匙 `SUB2API_FALLBACK_VISION_KEY`，或给分组挂视觉渠道 |
| 403 / "not allowed" / "image generation" | 密钥所属分组没开「允许生图」 | 换一把生图分组的密钥 |
| 503 "Service temporarily unavailable"（拆解那一步） | ① 视觉密钥所在分组没有视觉模型；② **模型名不对** | 先用 `curl -H "Authorization: Bearer $KEY" $SUB2API_BASE_URL/v1/models` 看这把密钥能用哪些模型，再用 `--vision-model <名字>` 指定。**本平台的视觉模型叫 `gemini-3.7-flash`**（不是网页版默认的 `gemini-3.5-flash`，实测那个会 503） |
| `no available accounts` | 分组里没有绑能出这个模型的账号 | 找管理员给分组绑账号 |
| 图片里出现汉字 | 提示词中段夹了中文 | 本技能包已按网页版的写法在末尾再压一遍；仍有就检查 `run.json` 里的 `prompt` |
| 图上出现别人的数字/规格 | 参考图规格没被清干净 | 看报告的 `referenceSpecs`（那是从图上读到的规格）；传 `--product-size` 让成品只许用我们的尺寸 |
| 出图太慢 / 超时 | 上游抖动，实测最慢 232 秒 | 异步通道会自己轮询 15 分钟；超时只是客户端不再等，任务还在跑，可用 task_id 查 |
| 商品被画小 / 被裁 | 参考图是 `detail`，或没给尺寸 | 正常现象（微距图本来不要求完整入镜）；使用类图请传 `--product-size` |

## 九、文件结构（提示词在哪）

```
skills/ai-image-hotcopy/
├── SKILL.md                       # 本文件
├── package.json
├── lib/
│   ├── aiImagePrompts.ts          # 【提示词副本】商品一致性锁定、Ozon 设计规范、场景库、配色推导
│   ├── aiImageHot.ts              # 【提示词副本】拆解提示词 + 版式解析 + 成卡（shot 分支规则都在这）
│   ├── gateway.ts                 # 网关客户端：拆解 / 异步生图 / 轮询 / 余额（无第三方依赖）
│   ├── creds.ts                   # 钥匙从哪来：优先读 **codex 自己的凭据**（零配置）
│   ├── doctor.ts                  # 能力自检：文本 / 看图 / 生图 三项
│   ├── store.ts                   # 记忆：档案 / 历史 / 模板（~/.chenshu-image）
│   ├── lessons.ts                 # 教训库：错误自动记住 + 下次自动绕开（含模型黑名单）
│   └── hotcopy.ts                 # 三步流程编排（CLI 与 MCP 共用）
├── bin/hotcopy.ts                 # 命令行
└── mcp/server.ts                  # MCP Server（stdio）
```

> ⚠️ 两个 `aiImage*.ts` 是 `frontend/src/api/` 下同名文件的**原样副本**。
> 网页版改了提示词，这里要重新复制一遍（复制后补相对 import 的 `.ts` 扩展名），
> 否则命令行和网页版会出两种图。
