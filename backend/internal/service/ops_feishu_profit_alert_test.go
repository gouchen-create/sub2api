package service

// 「亏钱就报」的验收点（2026-12-17 主人要求）：
//
//	1. 只要亏就报 —— 没有阈值：没有收入门槛、没有亏损比例门槛、没有 min_severity。
//	2. 按用户整合 —— 同一用户的很多笔亏损合成一条，消息里是笔数 + 累计收/付/亏。
//	3. 结论出来才报 —— 触发点是「上游成本落库」那一刻，不是定时扫报表。
//	4. 内部人员不报 —— 口径与「不计入盈亏」名单一致，否则天天报假警。
//
// 这组用例刻意只打纯函数（report / drainDue / buildProfitLossText）和一次
// flush，不启动 flusher 协程、不起 HTTP 服务：告警逻辑必须是可确定性复现的，
// 时间由用例给，不依赖真实时钟。

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/shopspring/decimal"
)

// newProfitLossTestNotifier 造一个不联网、时钟可控的告警器。
func newProfitLossTestNotifier(excluded ...int64) *opsProfitLossNotifier {
	excludedSet := make(map[int64]struct{}, len(excluded))
	for _, id := range excluded {
		excludedSet[id] = struct{}{}
	}
	notifier := newOpsProfitLossNotifier(nil, func(context.Context) map[int64]struct{} {
		return excludedSet
	})
	notifier.send = func(context.Context, string, string) bool { return true }
	return notifier
}

// profitLossTestAlert 造一笔亏损请求：收 0.002871、付 0.003444（截图里的第一行）。
func profitLossTestAlert(userID int64) ProfitLossAlert {
	return ProfitLossAlert{
		UserID:    userID,
		Model:     "gpt-5.6-sol",
		ChannelID: 7719,
		Revenue:   decimal.RequireFromString("0.002871"),
		Cost:      decimal.RequireFromString("0.003444"),
	}
}

// TestProfitLossAlertsOnFirstLossWithoutThreshold 是「不要阈值」的核心断言：
// 单笔 0.0005 美元的亏损，第一笔就要发，不等累计金额、不等任何窗口。
func TestProfitLossAlertsOnFirstLossWithoutThreshold(t *testing.T) {
	notifier := newProfitLossTestNotifier()
	now := time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local)

	notifier.report(context.Background(), profitLossTestAlert(540), now)
	messages := notifier.drainDue(now)

	if len(messages) != 1 {
		t.Fatalf("第一笔亏损就该发一条，实际 %d 条", len(messages))
	}
	if messages[0].userID != 540 {
		t.Fatalf("消息应按用户 #540 归集，实际 %d", messages[0].userID)
	}
	for _, want := range []string{
		"用户 #540",
		"累计 1 笔",
		"0.002871", // 收入
		"0.003444", // 成本
		"gpt-5.6-sol",
		"7719",
	} {
		if !strings.Contains(messages[0].text, want) {
			t.Fatalf("消息缺少 %q：\n%s", want, messages[0].text)
		}
	}
}

// TestProfitLossIgnoresProfitableAndBreakEven 确认「不亏不发」：
// 盈利与打平都不是告警范围，收入为 0 但成本 > 0 的仍然要发（一分钱没收到也照付）。
func TestProfitLossIgnoresProfitableAndBreakEven(t *testing.T) {
	cases := []struct {
		name    string
		revenue string
		cost    string
		want    int
	}{
		{name: "盈利", revenue: "0.0035", cost: "0.0030", want: 0},
		{name: "打平", revenue: "0.0030", cost: "0.0030", want: 0},
		{name: "成本高一点点", revenue: "0.0030", cost: "0.0031", want: 1},
		{name: "收入为零", revenue: "0", cost: "0.0031", want: 1},
	}
	now := time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			notifier := newProfitLossTestNotifier()
			notifier.report(context.Background(), ProfitLossAlert{
				UserID:    7,
				Model:     "gpt-5.6-sol",
				Revenue:   decimal.RequireFromString(tc.revenue),
				Cost:      decimal.RequireFromString(tc.cost),
			}, now)
			if got := len(notifier.drainDue(now)); got != tc.want {
				t.Fatalf("想要 %d 条，实际 %d 条", tc.want, got)
			}
		})
	}
}

// TestProfitLossAggregatesPerUserWithinCooldown 是「以用户分类、整合」的核心断言：
// 冷却期内同一用户的 3 笔只发 1 条；冷却到期后发的那条是「自上次报过以来」的累计额。
func TestProfitLossAggregatesPerUserWithinCooldown(t *testing.T) {
	notifier := newProfitLossTestNotifier()
	start := time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local)

	// 同一用户的 3 笔：第 1 笔立刻发，第 2、3 笔落在冷却期内，只累加不发送。
	notifier.report(context.Background(), profitLossTestAlert(540), start)
	first := notifier.drainDue(start)
	if len(first) != 1 {
		t.Fatalf("第一笔应发 1 条，实际 %d", len(first))
	}

	notifier.report(context.Background(), profitLossTestAlert(540), start.Add(5*time.Second))
	notifier.report(context.Background(), profitLossTestAlert(540), start.Add(10*time.Second))
	if got := notifier.drainDue(start.Add(10 * time.Second)); len(got) != 0 {
		t.Fatalf("冷却期内不该再发，实际发了 %d 条：%+v", len(got), got)
	}

	// 冷却到期：一条消息里应带上刚才那 2 笔的累计额。
	due := notifier.drainDue(start.Add(opsProfitLossUserCooldown + time.Second))
	if len(due) != 1 {
		t.Fatalf("冷却到期应发 1 条，实际 %d", len(due))
	}
	for _, want := range []string{"累计 2 笔", "0.005742", "0.006888"} {
		if !strings.Contains(due[0].text, want) {
			t.Fatalf("累计消息缺少 %q：\n%s", want, due[0].text)
		}
	}
}

// TestProfitLossKeepsUsersSeparate 确认整合键是用户，不是「所有亏损一把抓」：
// 两个用户各亏一笔 → 两条消息，金额不串。
func TestProfitLossKeepsUsersSeparate(t *testing.T) {
	notifier := newProfitLossTestNotifier()
	now := time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local)

	notifier.report(context.Background(), profitLossTestAlert(540), now)
	notifier.report(context.Background(), profitLossTestAlert(541), now)

	messages := notifier.drainDue(now)
	if len(messages) != 2 {
		t.Fatalf("两个用户应各一条，实际 %d 条", len(messages))
	}
	if messages[0].userID != 540 || messages[1].userID != 541 {
		t.Fatalf("消息应按用户升序：#540 在前，实际 %d/%d", messages[0].userID, messages[1].userID)
	}
}

// TestProfitLossSkipsExcludedUsers 确认内部人员不报：
// 他们的余额是管理员手工加的，收入不是真钱，报出来就是假警。
func TestProfitLossSkipsExcludedUsers(t *testing.T) {
	notifier := newProfitLossTestNotifier(522)
	now := time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local)

	notifier.report(context.Background(), profitLossTestAlert(522), now)
	if got := notifier.drainDue(now); len(got) != 0 {
		t.Fatalf("排除名单里的用户不该报，实际 %d 条", len(got))
	}

	// 名单外的人照报，确认过滤没有把整条通道关掉。
	notifier.report(context.Background(), profitLossTestAlert(540), now)
	if got := notifier.drainDue(now); len(got) != 1 {
		t.Fatalf("名单外用户应报 1 条，实际 %d 条", len(got))
	}
}

// TestProfitLossFlushSendsThroughWebhookConfig 确认 flush 真的把消息交给发送函数，
// 且用的是错误告警那份 webhook 配置（不新增第二份配置来源）。
func TestProfitLossFlushSendsThroughWebhookConfig(t *testing.T) {
	var mu sync.Mutex
	var sent []string
	notifier := newProfitLossTestNotifier()
	notifier.loadConfig = func(context.Context) (*OpsFeishuNotificationConfig, error) {
		return &OpsFeishuNotificationConfig{Enabled: true, WebhookURL: "https://open.feishu.cn/open-apis/bot/v2/hook/WEBHOOK_TOKEN"}, nil
	}
	notifier.send = func(_ context.Context, url, text string) bool {
		mu.Lock()
		defer mu.Unlock()
		if url == "" {
			t.Fatalf("发送时 URL 不该为空")
		}
		sent = append(sent, text)
		return true
	}

	now := time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local)
	notifier.report(context.Background(), profitLossTestAlert(540), now)
	notifier.flush(now)

	mu.Lock()
	defer mu.Unlock()
	if len(sent) != 1 {
		t.Fatalf("应发出 1 条，实际 %d 条", len(sent))
	}
	if !strings.Contains(sent[0], "亏钱告警") {
		t.Fatalf("发出去的不是亏损告警：%s", sent[0])
	}
}

// TestProfitLossFlushDropsWhenDisabled 确认通道关闭时静默丢弃，不报错、不重试。
func TestProfitLossFlushDropsWhenDisabled(t *testing.T) {
	called := false
	notifier := newProfitLossTestNotifier()
	notifier.loadConfig = func(context.Context) (*OpsFeishuNotificationConfig, error) {
		return &OpsFeishuNotificationConfig{Enabled: false, WebhookURL: "https://open.feishu.cn/open-apis/bot/v2/hook/WEBHOOK_TOKEN"}, nil
	}
	notifier.send = func(context.Context, string, string) bool { called = true; return true }

	now := time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local)
	notifier.report(context.Background(), profitLossTestAlert(540), now)
	notifier.flush(now)

	if called {
		t.Fatalf("配置关闭时不该发消息")
	}
}

// TestBuildProfitLossTextStaysShort 确认消息不会超长：
// 多模型、多渠道的用户，模型名与渠道 ID 各只列前 3 个。
func TestBuildProfitLossTextStaysShort(t *testing.T) {
	bucket := &opsProfitLossBucket{
		userID:     540,
		reqs:       42,
		revenue:    decimal.RequireFromString("0.100000"),
		cost:       decimal.RequireFromString("0.120000"),
		firstAt:    time.Date(2026, 12, 17, 14, 0, 0, 0, time.Local),
		lastAt:     time.Date(2026, 12, 17, 14, 30, 0, 0, time.Local),
		models:     map[string]struct{}{"gpt-5.6-sol": {}, "gpt-5.6-terra": {}, "gpt-5.5-sol": {}, "gpt-5.5-terra": {}},
		channelIDs: map[int]struct{}{7719: {}, 7720: {}, 7721: {}, 7722: {}},
	}
	text := buildProfitLossText(bucket)

	if got := len([]rune(text)); got > opsFeishuMessageMaxRunes {
		t.Fatalf("消息长度 %d 超过飞书单条上限 %d：%s", got, opsFeishuMessageMaxRunes, text)
	}
	if strings.Count(text, "、") > 4 {
		t.Fatalf("模型/渠道应各裁到 3 个，实际：%s", text)
	}
	if !strings.Contains(text, "-20.0%") {
		t.Fatalf("应出现毛利率 -20.0%%（100 收 120 付）：%s", text)
	}
}
