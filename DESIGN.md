# 辰数 Sub2API — Design System

> Single source of truth for the console UI. English by rule; UI copy stays Simplified Chinese.
> Scope: 96 views, 245 components. Stack stays Vue 3 + Vite + Tailwind (existing project wins).

## 1. Product character

A paid AI-gateway console. Users arrive to spend money, check quota, and verify what they bought.
The UI must read as **operational, calm, and trustworthy**: dense where data lives, quiet everywhere else.

Reference posture (benchmark tier): Stripe Dashboard (data density + restraint), Linear (typography
rhythm, keyboard-first), Cloudflare (status semantics for infrastructure).

## 1.1 Chosen direction — Editorial console (方案 C)

Selected by the owner from three mockups. Paper-toned surfaces, a serif display face for page
titles and headline numbers, hairline rules instead of card shadows, one blue accent for actions.

| Token | Value |
| --- | --- |
| Page background | `#faf8f4` (paper) |
| Surface | `#ffffff` (cards only when data density demands it) |
| Hairline | `#e2ddd3` |
| Ink | `#1a1714` |
| Ink muted | `#6b6358` |
| Accent | `#3875f6` (logo blue) — actions and links only, never large fills |
| Display face | `Georgia, "Songti SC", "Noto Serif SC", serif` |
| Text face | `system-ui, "PingFang SC", "Noto Sans SC", sans-serif` |
| Radius | 4px (inputs/buttons), 6px (containers) — no pill chrome outside tags |
| Shadow | none; separation comes from 1px hairlines |

Rules: page titles and headline figures are serif; running text and controls are sans; uppercase
11px by 0.16em letter-spacing for section eyebrow labels; numbers always tabular.

## 2. Typography

| Lane | Size / weight | Use |
| --- | --- | --- |
| Page title | 20px / 600, tracking -0.01em | one per view, in the page header |
| Section title | 14px / 600 | card headers |
| Body | 13px / 400, 1.6 line-height | default text |
| Meta | 12px / 400, muted | timestamps, helper copy |
| Numeric | 13px / 500, tabular-nums | prices, tokens, percentages |
| Label | 12px / 500, muted | form labels (never placeholders as labels) |

Rules: no more than three sizes in one card; never center long text; numbers always tabular.

## 3. Color

Brand is the **logo blue** sampled from `frontend/public/logo.svg`: 500 = #3875F6, 600 = #2560E5.
The rest of the logo palette (#A5BFFF, #39D9E7, #79F4BD) is used only for data accents, not chrome.
Semantic tokens only — components never reach for raw palette values.

| Token | Light | Dark | Meaning |
| --- | --- | --- | --- |
| `--surface` | #ffffff | #0f1517 | cards, panels |
| `--surface-sunken` | #f8fafc | #0b1012 | page background |
| `--border` | #e5e7eb | #243036 | hairlines, table rules |
| `--text-strong` | #111827 | #f3f4f6 | titles, values |
| `--text` | #374151 | #d1d5db | body |
| `--text-muted` | #6b7280 | #8b96a0 | meta, labels |
| `--brand` | #3875f6 | #7ea5ff | primary action, active nav |
| `--success` | #059669 | #34d399 | pass, enabled |
| `--warning` | #d97706 | #fbbf24 | degraded, quota low |
| `--danger` | #dc2626 | #f87171 | fail, destructive |

Status is never color-only: pair the color with a word (通过 / 警告 / 失败).

## 4. Spacing, radius, elevation

- Spacing scale 4/8/12/16/20/24/32; card padding 20px; page gutter 24px (16px under 768px).
- Radius: inputs and buttons 8px, cards 12px, pills 999px. Never mix 6px and 14px on one surface.
- Elevation: one shadow token for floating layers only. Cards use a hairline border, not a shadow.
- Density: **compact console** — table rows 36px, form rows 40px, card padding 16px (20px on ≥1280px),
  body 13px, meta 12px. No card taller than the viewport unless it holds a chart.

## 5. Layout grammar

Every authenticated page follows the same skeleton:

```
AppLayout (sidebar + topbar, existing)
└── page gutter (24px)
    ├── PageHeader   title · one-line purpose · actions (right)
    ├── Toolbar      filters / segmented / search — one row, wraps under 900px
    ├── Content      cards, tables, charts
    └── Footnote     provenance, legend, last-updated (muted 12px)
```

One primary action per screen. Secondary actions are outline buttons; destructive actions are text
buttons with a confirm step, placed last.

## 6. Components (primitives to build once, then reuse)

| Primitive | Contract |
| --- | --- |
| `AppPage` | gutter + max-width 1440px + vertical rhythm 20px |
| `PageHeader` | title, description, actions slot; description never restates the title |
| `AppCard` | surface, hairline border, 20px padding, optional header with title + action |
| `AppButton` | variants primary / outline / ghost / danger; sizes sm / md; loading state |
| `AppInput` `AppSelect` `AppSwitch` | label above, hint below, error replaces hint |
| `AppTabs` | segmented control, keeps container height fixed across tabs |
| `AppTable` | sticky header, 40px rows, numeric columns right-aligned tabular, empty state built in |
| `AppEmpty` | icon + one sentence + one action; never a decorative illustration |
| `AppStatus` | pass / warn / fail / idle + label text |

Existing ad-hoc classes (`.card`, `.btn`) get migrated onto these primitives; no page keeps local
button or input styling.

## 7. States

Every data surface defines four states: **loading** (skeleton matching final layout, no spinner-only),
**empty** (what it is + how to create the first item), **error** (what failed + retry), **partial**
(some rows failed: show the rest, mark the gap). Hover/focus/active/disabled are defined on primitives,
never per instance. Focus ring: 2px brand at 40% alpha, offset 2px.

## 8. Motion

Functional tier only. 120ms ease-out for hover/focus, 180ms for expand/collapse, 200ms for tab panels.
No entrance animations, no parallax, no spring. Any list longer than 40 rows stays unanimated.

## 9. Iconography

One family (Phosphor-class outline, 1.5px stroke), 16px inline / 20px in nav. Brand marks come from
the existing `thesvg` pipeline. No hand-drawn SVG as UI filler, no emoji in chrome.

## 10. Migration plan (batched, 96 views)

1. **Foundation** — tokens, primitives, this file, one pilot page (模型体检).
2. **Money & keys** — 仪表盘, API 密钥, 使用记录, 充值/订阅/订单.
3. **Operations** — 账号, 分组, 渠道, 监控, 优惠码/兑换码.
4. **Admin** — 系统设置（3800 行拆分为 11 个面板组件）, 用户, 公告, 操作日志.
5. **Long tail** — 其余页面, 统一空态/错误态/表格密度.

Each batch: primitives first, then pages, then a five-viewport sweep (375 / 768 / 1024 / 1440 / 1920),
then one commit. No batch starts before the previous one passes its sweep.