package service

// 「亏钱就报」：以用户为单位整合，盈亏结论一出来就推飞书。
//
// 与 ops_feishu_notify.go 的分工：那个文件管**请求错误**（HTTP 失败）。
// 本文件管**账**——HTTP 200 的请求照样可能在亏钱，而亏钱从来不是一条错误，
// 所以它永远进不了那条通道（2026-12-17 主人问「为什么这是负的但飞书没有报错」，
// 根因就在这里）。
//
// 阈值：**没有**。2026-12-17 主人明确要求「不要阈值了，直接就是亏钱就在飞书报错」。
// 因此本文件既不读 min_severity（亏损没有 HTTP 状态码），也不读
// batching_window_seconds（那是错误合并窗口，亏损用不上），只看一个条件：
// 上游真实扣费 > 本站向用户收的钱。
//
// 触发点选在「上游成本落库之后」，而不是 cron 轮询：成本是事后回填的
// （P50≈13s、P99≈599s，见 upstream_cost.go 顶部），在那之前**没有人**知道
// 这笔是赚还是亏。所以「结论出来就报」的唯一自然位置是
// UpstreamCostService.resolveOne 里那条 UPDATE ... RETURNING 之后——
// 结论与写入是同一个原子动作，既不多查一次库，也不会读到旧值。
//
// 整合粒度是**用户**：同一用户的亏损请求在冷却期内累加成一笔总额，消息里给
// 笔数 + 累计收/付/亏 + 模型 + 渠道。冷却期 1 分钟的含义是「还在亏就每分钟
// 提醒一次，每次都是自上次报过以来的累计额」——一笔不漏，但不会每笔一条把群刷爆。
//
// 发送时机：ReportProfitLoss 只在内存里累加，网络请求由 2 秒一次的 flusher
// 发出。取数任务的周期不能被 webhook 的超时（5s）拖住，这条边界必须守住。

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/logger"
	"github.com/Wei-Shaw/sub2api/internal/pkg/pagination"
	"github.com/shopspring/decimal"
)

const (
	// opsProfitLossLogComponent 本文件所有日志的组件名。
	opsProfitLossLogComponent = "service.ops_profit_loss"

	// opsProfitLossFlushInterval 是「结论 → 进群」的最大延迟。
	//
	// 2 秒的理由：主人要「立马」。取数任务本身是 30 秒一轮，一天最多处理几万笔，
	// 每笔都立刻发就是刷屏；2 秒足够把同一用户同一瞬间的几十笔合成一条，
	// 又短到在群里看起来就是「刚亏就报了」。
	opsProfitLossFlushInterval = 2 * time.Second

	// opsProfitLossUserCooldown 是同一用户两条告警之间的最小间隔。
	//
	// 亏损是**持续状态**不是瞬时事件：一条倍率倒挂的链路会整天亏。若每笔都报，
	// 主人手机就没有安静的时候。1 分钟意味着「还在亏」这件事每分钟提醒一次，
	// 而每条消息里的金额是这段时间的累计额 —— 报得少，但一笔钱都不会漏。
	opsProfitLossUserCooldown = time.Minute

	// opsProfitLossMaxModels 消息里最多列几个模型名（多模型用户不刷屏）。
	opsProfitLossMaxModels = 3

	// opsProfitLossMaxBuckets 内存里最多攒多少个用户。
	//
	// 封顶的理由与其它告警一致：异常时（例如上游账单整体回刷）不能让一个 map
	// 无界增长把进程拖死。超出后新用户直接丢弃并记一次日志，已有的用户照常累计。
	opsProfitLossMaxBuckets = 5000

	// opsProfitLossExcludedCacheTTL 是「不计入盈亏」名单的内存缓存时长。
	//
	// 与 usage_profit_exclusion.go 的 30 秒保持一致：改完名单最多半分钟生效，
	// 又不会让每笔亏损请求都去打一次 settings 表。
	opsProfitLossExcludedCacheTTL = 30 * time.Second
)

// ProfitLossAlert 是一笔**已经结账、且确认亏钱**的请求。
//
// 由取数任务在成本落库的同时构造，金额一律是上游原币（A6 为 USD）：
// 本站的「费用」与上游的「成本」同币种直接相减才有意义（见 248 号迁移）。
type ProfitLossAlert struct {
	// UserID 这笔请求的归属用户，也是告警的整合键。
	UserID int64
	// Model 请求的公开模型名，用于在消息里点明是哪条链路。
	Model string
	// ChannelID 上游实际计费渠道；0 表示上游账单没回传渠道。
	ChannelID int
	// Revenue 本站向用户收的钱（usage_logs.actual_cost）。
	Revenue decimal.Decimal
	// Cost 上游真实扣费（usage_logs.upstream_cost_original）。
	Cost decimal.Decimal
}

// ProfitLossReporter 是「亏钱就报」的接收端，由 OpsService 实现。
//
// 单独抽接口而不是让取数任务直接依赖 *OpsService：取数任务只需要「把结论扔出去」，
// 不该顺带获得查询运维数据的全部能力；也让取数那一侧的测试不必构造整个 OpsService。
type ProfitLossReporter interface {
	ReportProfitLoss(ctx context.Context, alert ProfitLossAlert)
}

// opsProfitLossBucket 是一个用户待发告警的累加器。
type opsProfitLossBucket struct {
	userID     int64
	reqs       int
	revenue    decimal.Decimal
	cost       decimal.Decimal
	firstAt    time.Time
	lastAt     time.Time
	lastModel  string
	channelIDs map[int]struct{}
	models     map[string]struct{}
	// lastSentAt 上一次为该用户发出告警的时刻；零值表示「还没报过」，
	// 因此第一笔亏损不需要等冷却，下一轮 flush 就发。
	lastSentAt time.Time
}

// opsProfitLossMessage 是一条待发消息（一个用户一条）。
type opsProfitLossMessage struct {
	userID int64
	text   string
}

// opsProfitLossNotifier 把亏损请求按用户合并后推飞书。
type opsProfitLossNotifier struct {
	loadConfig   func(ctx context.Context) (*OpsFeishuNotificationConfig, error)
	loadExcluded func(ctx context.Context) map[int64]struct{}
	send         func(ctx context.Context, webhookURL, text string) bool

	flusherOnce sync.Once

	mu             sync.Mutex
	buckets        map[int64]*opsProfitLossBucket
	excluded       map[int64]struct{}
	excludedAt     time.Time
	excludedLoaded bool
}

// newOpsProfitLossNotifier 创建告警器。构造阶段不做任何 IO。
func newOpsProfitLossNotifier(
	loadConfig func(ctx context.Context) (*OpsFeishuNotificationConfig, error),
	loadExcluded func(ctx context.Context) map[int64]struct{},
) *opsProfitLossNotifier {
	return &opsProfitLossNotifier{
		loadConfig:   loadConfig,
		loadExcluded: loadExcluded,
		send:         defaultOpsProfitLossSend,
		buckets:      make(map[int64]*opsProfitLossBucket),
	}
}

// defaultOpsProfitLossSend 走与错误告警同一个发送实现（同一份 webhook 配置、
// 同一套 600 字截断），失败只记日志：少一条告警不能影响取数。
func defaultOpsProfitLossSend(ctx context.Context, webhookURL, text string) bool {
	if err := sendFeishuWebhookText(ctx, webhookURL, text); err != nil {
		log.Printf("[OpsFeishu] profit alert send failed: %v", err)
		return false
	}
	return true
}

// ReportProfitLoss 实现 ProfitLossReporter：接住一笔已结账的亏损请求，按用户累加。
//
// 只做内存操作，不做网络请求，也不等待任何东西 —— 取数任务的节奏不能被告警拖住。
// 「不亏」与「打平」（上游扣费 <= 本站收入）在这里就被丢掉：主人要的是亏钱告警，
// 不是每日报表。
func (s *OpsService) ReportProfitLoss(ctx context.Context, alert ProfitLossAlert) {
	if s == nil || s.profitLossNotifier == nil {
		return
	}
	notifier := s.profitLossNotifier
	notifier.report(ctx, alert, time.Now())
	// 推送协程惰性启动：只有第一次真的出现亏损才起，没亏损的部署不多一个空转的 ticker。
	notifier.ensureFlusher()
}

// report 是 ReportProfitLoss 的实现主体，独立出来便于用固定时钟做单测。
func (n *opsProfitLossNotifier) report(ctx context.Context, alert ProfitLossAlert, now time.Time) {
	if n == nil || alert.UserID <= 0 {
		return
	}
	// 亏钱的唯一判据：上游真实扣费严格大于本站收入。
	// 收入为 0 而成本为正（免费额度/内部调账）同样算亏，照样报。
	if !alert.Cost.GreaterThan(alert.Revenue) {
		return
	}
	if n.isExcluded(ctx, alert.UserID, now) {
		// 内部人员的收入是管理员手工加的、并非真实收款，把他们算进亏损等于报假警。
		// 口径与「不计入盈亏」名单完全一致（usage_profit_exclusion.go）。
		return
	}
	n.accumulate(alert, now)
}

// isExcluded 判断用户是否在「不计入盈亏」名单里，名单带 30 秒缓存。
func (n *opsProfitLossNotifier) isExcluded(ctx context.Context, userID int64, now time.Time) bool {
	if n.loadExcluded == nil {
		return false
	}
	n.mu.Lock()
	if n.excludedLoaded && now.Sub(n.excludedAt) < opsProfitLossExcludedCacheTTL {
		_, ok := n.excluded[userID]
		n.mu.Unlock()
		return ok
	}
	n.mu.Unlock()

	ids := n.loadExcluded(ctx)

	n.mu.Lock()
	n.excluded = ids
	n.excludedAt = now
	n.excludedLoaded = true
	n.mu.Unlock()
	_, ok := ids[userID]
	return ok
}

// accumulate 把一笔亏损并入该用户的桶。调用方必须已确认「确实在亏」。
func (n *opsProfitLossNotifier) accumulate(alert ProfitLossAlert, now time.Time) {
	n.mu.Lock()
	defer n.mu.Unlock()

	bucket, ok := n.buckets[alert.UserID]
	if !ok {
		if len(n.buckets) >= opsProfitLossMaxBuckets {
			log.Printf("[OpsFeishu] profit alert bucket cap reached (%d), dropping user %d",
				opsProfitLossMaxBuckets, alert.UserID)
			return
		}
		bucket = &opsProfitLossBucket{
			userID:     alert.UserID,
			firstAt:    now,
			channelIDs: make(map[int]struct{}),
			models:     make(map[string]struct{}),
		}
		n.buckets[alert.UserID] = bucket
	}

	bucket.reqs++
	bucket.revenue = bucket.revenue.Add(alert.Revenue)
	bucket.cost = bucket.cost.Add(alert.Cost)
	bucket.lastAt = now
	if model := strings.TrimSpace(alert.Model); model != "" {
		bucket.lastModel = model
		bucket.models[model] = struct{}{}
	}
	if alert.ChannelID > 0 {
		bucket.channelIDs[alert.ChannelID] = struct{}{}
	}
}

// drainDue 取出所有冷却到期的用户，生成消息并把它们的累加器清零。
//
// 清零而不是删除：用户 ID 保留下来，这样 next 一次亏损仍然复用同一个桶，
// lastSentAt 继续生效 —— 否则「每分钟一条」会退化成「每笔一条」。
func (n *opsProfitLossNotifier) drainDue(now time.Time) []opsProfitLossMessage {
	n.mu.Lock()
	defer n.mu.Unlock()

	if len(n.buckets) == 0 {
		return nil
	}
	out := make([]opsProfitLossMessage, 0, len(n.buckets))
	for userID, bucket := range n.buckets {
		if bucket.reqs == 0 {
			continue
		}
		if !bucket.lastSentAt.IsZero() && now.Sub(bucket.lastSentAt) < opsProfitLossUserCooldown {
			continue
		}
		out = append(out, opsProfitLossMessage{userID: userID, text: buildProfitLossText(bucket)})
		bucket.reqs = 0
		bucket.revenue = decimal.Zero
		bucket.cost = decimal.Zero
		bucket.firstAt = time.Time{}
		bucket.models = make(map[string]struct{})
		bucket.channelIDs = make(map[int]struct{})
		bucket.lastSentAt = now
	}
	if len(out) == 0 {
		return nil
	}
	// 用户 ID 升序：多个用户同时亏时，消息顺序稳定，便于对照。
	sort.Slice(out, func(i, j int) bool { return out[i].userID < out[j].userID })
	return out
}

// ensureFlusher 惰性启动推送协程：只有第一次真的出现亏损才起。
func (n *opsProfitLossNotifier) ensureFlusher() {
	if n == nil {
		return
	}
	n.flusherOnce.Do(func() {
		go func() {
			ticker := time.NewTicker(opsProfitLossFlushInterval)
			defer ticker.Stop()
			for range ticker.C {
				n.flush(time.Now())
			}
		}()
	})
}

// flush 把冷却到期的消息发出去。配置关闭/没配 webhook 时静默丢弃：
// 告警通道没开是运维的选择，不该在取数日志里刷成错误。
func (n *opsProfitLossNotifier) flush(now time.Time) {
	messages := n.drainDue(now)
	if len(messages) == 0 {
		return
	}
	var cfg *OpsFeishuNotificationConfig
	if n.loadConfig != nil {
		loaded, err := n.loadConfig(context.Background())
		if err != nil {
			log.Printf("[OpsFeishu] profit alert config load failed: %v", err)
			return
		}
		cfg = loaded
	}
	if cfg == nil || !cfg.Enabled {
		return
	}
	url := strings.TrimSpace(cfg.WebhookURL)
	if url == "" {
		return
	}
	send := n.send
	if send == nil {
		send = defaultOpsProfitLossSend
	}
	for _, message := range messages {
		send(context.Background(), url, message.text)
	}
}

// buildProfitLossText 生成一条「某用户在亏钱」的飞书文本。
//
// 写法沿用错误告警的约定：第一行就能看出「谁、亏了多少」，细节往下排；
// 总长靠 sendFeishuWebhookText 的 600 字截断兜住（模型名最多列 3 个，
// 渠道最多列 3 个，正常不会触发截断）。
func buildProfitLossText(bucket *opsProfitLossBucket) string {
	if bucket == nil {
		return ""
	}
	loss := bucket.revenue.Sub(bucket.cost)
	var sb strings.Builder
	_, _ = sb.WriteString(fmt.Sprintf("【辰数·亏钱告警】用户 #%d 在亏钱\n", bucket.userID))
	_, _ = sb.WriteString(fmt.Sprintf("累计 %d 笔：收入 $%s，上游成本 $%s，盈亏 $%s",
		bucket.reqs,
		bucket.revenue.StringFixed(6),
		bucket.cost.StringFixed(6),
		loss.StringFixed(6),
	))
	if bucket.revenue.IsPositive() {
		pct := loss.Div(bucket.revenue).Mul(decimal.NewFromInt(100))
		_, _ = sb.WriteString(fmt.Sprintf("（%s%%）", pct.StringFixed(1)))
	} else {
		_, _ = sb.WriteString("（一分钱没收到，成本照付）")
	}
	_, _ = sb.WriteString("\n")

	if models := profitLossNames(bucket.models, opsProfitLossMaxModels); models != "" {
		_, _ = sb.WriteString("模型：" + models + "\n")
	}
	if channels := profitLossChannels(bucket.channelIDs, opsProfitLossMaxModels); channels != "" {
		_, _ = sb.WriteString("上游渠道：" + channels + "\n")
	}
	if !bucket.firstAt.IsZero() && !bucket.lastAt.IsZero() {
		_, _ = sb.WriteString(fmt.Sprintf("时间：%s → %s\n",
			bucket.firstAt.Format("01-02 15:04:05"),
			bucket.lastAt.Format("01-02 15:04:05"),
		))
	}
	_, _ = sb.WriteString("处置：把这份售价抬到上游倍率以上，或拉黑该渠道换源")
	return sb.String()
}

// profitLossNames 把去重后的模型名排序、裁到上限，用「、」连成一句。
func profitLossNames(set map[string]struct{}, max int) string {
	names := make([]string, 0, len(set))
	for name := range set {
		names = append(names, name)
	}
	if len(names) == 0 {
		return ""
	}
	sort.Strings(names)
	if len(names) > max {
		names = names[:max]
	}
	return strings.Join(names, "、")
}

// profitLossChannels 把渠道 ID 排序、裁到上限，用「、」连成一句。
func profitLossChannels(set map[int]struct{}, max int) string {
	ids := make([]int, 0, len(set))
	for id := range set {
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return ""
	}
	sort.Ints(ids)
	if len(ids) > max {
		ids = ids[:max]
	}
	parts := make([]string, 0, len(ids))
	for _, id := range ids {
		parts = append(parts, fmt.Sprintf("%d", id))
	}
	return strings.Join(parts, "、")
}

// loadProfitExcludedUserIDs 返回「不需要亏损告警」的用户集合，供告警侧复用。
//
// 两部分，合并成一份缓存（30 秒）：
//  1. **内部/测试账号名单**（usage_profit_exclude_user_ids）—— 与「不计入盈亏」
//     那份完全同一份数据。注意它存在 reconciliation_sync_state 表里，**不是**
//     settings 表：2026-12-18 第一版读错表（settings），结果是名单永远为空、
//     每个人的亏损都报，并且每 30 秒刷一条 SETTING_NOT_FOUND。
//  2. **管理员**（users.role = 'admin'）—— 主人 2026-12-18 明确要求「只要真实
//     用户，管理员和测试账号不需要提示」。管理员的余额是手工调的，报出来是假警。
//     这一条按角色实时判定，不依赖有人记得把新管理员手动加进名单。
//
// 两处读取各自失败时都只记一条日志并继续用另一部分：宁可多报一条假亏损，
// 也不要因为一次读抖动把真实客户的亏损静默掉。
func (s *OpsService) loadProfitExcludedUserIDs(ctx context.Context) map[int64]struct{} {
	if s == nil {
		return nil
	}
	out := make(map[int64]struct{}, 8)

	if s.profitExclusionStateRepo != nil {
		raw, err := s.profitExclusionStateRepo.Get(ctx, UsageProfitExcludeStateKey)
		if err != nil {
			logger.LegacyPrintf(opsProfitLossLogComponent, "profit_exclusion_read_failed: err=%v", err)
		} else if raw = strings.TrimSpace(raw); raw != "" && raw != "[]" {
			var ids []int64
			if err := json.Unmarshal([]byte(raw), &ids); err != nil {
				logger.LegacyPrintf(opsProfitLossLogComponent, "profit_exclusion_parse_failed: err=%v", err)
			} else {
				for _, id := range ids {
					if id > 0 {
						out[id] = struct{}{}
					}
				}
			}
		}
	}

	for _, id := range s.listAdminUserIDs(ctx) {
		out[id] = struct{}{}
	}

	if len(out) == 0 {
		return nil
	}
	return out
}

// listAdminUserIDs 列出全部未删除的管理员 ID。
//
// 分页拉取（复用 ops 里同一个页大小），并且硬上限 1000 页：管理员数量是个位数，
// 万一这里因为过滤条件写错变成全表翻页，宁可放弃这次判定（返回已拿到的部分）
// 也不能把后台打满。
func (s *OpsService) listAdminUserIDs(ctx context.Context) []int64 {
	if s.userRepo == nil {
		return nil
	}
	out := make([]int64, 0, 4)
	page := 1
	for {
		users, pageInfo, err := s.userRepo.ListWithFilters(ctx, pagination.PaginationParams{
			Page:     page,
			PageSize: opsAccountsPageSize,
		}, UserListFilters{
			Role: RoleAdmin,
		})
		if err != nil {
			logger.LegacyPrintf(opsProfitLossLogComponent, "profit_admin_list_failed: err=%v", err)
			return out
		}
		for i := range users {
			if users[i].ID > 0 {
				out = append(out, users[i].ID)
			}
		}
		if len(users) == 0 || (pageInfo != nil && int64(len(out)) >= pageInfo.Total) || len(users) < opsAccountsPageSize {
			return out
		}
		page++
		if page > 1000 {
			logger.LegacyPrintf(opsProfitLossLogComponent, "profit_admin_list_aborted: too many pages")
			return out
		}
	}
}
