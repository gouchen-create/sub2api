package service

import (
	"fmt"
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
)

// 智力检测人工审核不通过 → 禁用上游渠道时，自动生成的那句「封禁理由」。
//
// 2026-12-22 主人要求：「智力检测人工审核不通过时把上游渠道禁用掉，封禁理由自动生成，
// 比如模型降智等等」。
//
// 设计原则（改之前先看）：
//  1. **一句话说完**：这段文字会进账号的 error_message，在账号管理页那一行里显示，
//     长了会被截断，也没人看得完。所以「标签（事实引用）」这个形状固定死。
//  2. **标签必须是已经发生的事**，而且用词由主人定死（2026-12-22 17:3x 给的原话）：
//     模型有点降智 / 渠道回应超时 / 输出被截断，代码不全 / 作品不能展示，代码不全 /
//     跑测被中断 / 作品不满意。这六句和 run 的 status / verdict / error_code 一一对应，
//     不写「疑似」「可能」这种上了台面站不住的说法，也不自己另造词。
//  3. **带上定位信息**：run 号、模型、耗时、作品字节数、时间。以后要复核这一刀砍得对不对，
//     凭这一句就能把原始记录翻出来，不用再问是谁在什么时候点的。
const (
	intelligenceCheckBanReasonMaxRunes = 180
	// BanReasonTagModelDegraded 出稿了、管理员也看过，就是不合格（主人原话「模型有点降智」）。
	BanReasonTagModelDegraded = "模型有点降智"
	// BanReasonTagNoArtifact 跑测完了但没有可用作品（主人原话「作品不能展示，代码不全」）。
	BanReasonTagNoArtifact = "作品不能展示，代码不全"
	// BanReasonTagTruncated 上游把流掐了，作品不完整（主人原话「输出被截断，代码不全」）。
	BanReasonTagTruncated = "输出被截断，代码不全"
	// BanReasonTagTimeout 到超时时间还没交付（主人原话「渠道回应超时」）。
	BanReasonTagTimeout = "渠道回应超时"
	// BanReasonTagInterrupted 进程重启等原因（主人原话「跑测被中断」）。
	BanReasonTagInterrupted = "跑测被中断"
	// BanReasonTagRejected 兜底标签，不该出现但必须有个说法（主人原话「作品不满意」）。
	BanReasonTagRejected = "作品不满意"
)

// BuildIntelligenceCheckBanReason 生成禁用渠道时写进账号的那句理由。
//
// 入参是那条被判「不通过」的跑测记录；返回空串表示「这次不该自动写理由」
// （理论上只有 run 为空），调用方据此决定要不要动账号。
func BuildIntelligenceCheckBanReason(run *IntelligenceCheckRun) string {
	if run == nil {
		return ""
	}
	reason := intelligenceCheckBanReasonHeadline(run) + intelligenceCheckBanReasonFacts(run)
	// A6 的拉黑表单最少收 5 个字：正常情况下这句话远长于 5 个字，
	// 但这里仍兜一道 —— 万一以后有人把标签/细节改短了，别让提交过去的理由被 A6 拒掉。
	if len([]rune(reason)) < intelligenceCheckRedoReasonMinRunes {
		reason += "（自动生成）"
	}
	if len([]rune(reason)) > intelligenceCheckBanReasonMaxRunes {
		reason = string([]rune(reason)[:intelligenceCheckBanReasonMaxRunes]) + "…"
	}
	return reason
}

// intelligenceCheckBanReasonHeadline 标签本体：tag 或「tag：补充说明」。
//
// 为什么允许 detail 为空：主人给的那几句话本身已经把事说全了（「输出被截断，代码不全」），
// 再拼一句解释就成了啰嗦；只有「跑测被中断」这一种要额外说明「不是上游的错」。
func intelligenceCheckBanReasonHeadline(run *IntelligenceCheckRun) string {
	tag, detail := intelligenceCheckBanReasonTag(run)
	if detail == "" {
		return tag
	}
	return tag + "：" + detail
}

// intelligenceCheckBanReasonTag 决定标签与补充说明（补充说明可为空）。
func intelligenceCheckBanReasonTag(run *IntelligenceCheckRun) (string, string) {
	if run.Status != IntelligenceCheckStatusCompleted {
		switch run.ErrorCode {
		case IntelligenceCheckErrTimeout:
			return BanReasonTagTimeout, ""
		case IntelligenceCheckErrStreamIncomplete:
			return BanReasonTagTruncated, ""
		case IntelligenceCheckErrNoHTML:
			return BanReasonTagNoArtifact, ""
		case IntelligenceCheckErrInterrupted:
			// 唯一保留补充说明的一条：被系统回收不是上游的错，
			// 不写清楚会让以后看这条理由的人以为是渠道挂了。
			return BanReasonTagInterrupted, "系统回收导致，需重跑确认（不代表模型质量）"
		default:
			return BanReasonTagNoArtifact, ""
		}
	}
	if strings.TrimSpace(run.Verdict) == IntelligenceCheckVerdictFail {
		// 出稿了但作品不合格 —— 主人说的「模型有点降智」就是这一类。
		return BanReasonTagModelDegraded, ""
	}
	return BanReasonTagRejected, ""
}

// intelligenceCheckBanReasonFacts 拼出「（run #931 · glm-5.3 · 359.2s · 作品 15106 字节 · 2026-12-22 09:55）」。
func intelligenceCheckBanReasonFacts(run *IntelligenceCheckRun) string {
	parts := make([]string, 0, 5)
	if run.ID > 0 {
		parts = append(parts, fmt.Sprintf("run #%d", run.ID))
	}
	if model := strings.TrimSpace(run.ModelID); model != "" {
		parts = append(parts, model)
	}
	if run.LatencyMs > 0 {
		parts = append(parts, fmt.Sprintf("%.1fs", float64(run.LatencyMs)/1000))
	}
	if run.HTMLBytes > 0 {
		parts = append(parts, fmt.Sprintf("作品 %d 字节", run.HTMLBytes))
	}
	if !run.CreatedAt.IsZero() {
		// 时间必须按平台配置的时区显示：库里是 timestamptz，读出来是 UTC，
		// 直接 Format 会比人看到的挂钟时间早 8 小时（主人会以为这条记录是凌晨跑的）。
		parts = append(parts, run.CreatedAt.In(timezone.Location()).Format("2006-01-02 15:04"))
	}
	if len(parts) == 0 {
		return ""
	}
	return "（" + strings.Join(parts, " · ") + "）"
}
