package service

import (
	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
)

// 智力检测的错误值。多数业务性失败（没配模型、没有 HTML、作品过大）不返回 error，
// 而是写进跑测记录的 error_code 字段；这里只放"整个功能不可用"这类需要 HTTP 状态码的错误。
var (
	// ErrIntelligenceCheckDisabled 功能总开关关闭时，用户侧作品墙整体不可用。
	ErrIntelligenceCheckDisabled = infraerrors.Forbidden(
		"INTELLIGENCE_CHECK_DISABLED",
		"intelligence check feature is disabled",
	)
	// ErrIntelligenceCheckInvalidVerdict 评审结论非法：只接受 pass / fail。
	ErrIntelligenceCheckInvalidVerdict = infraerrors.BadRequest(
		"INTELLIGENCE_CHECK_INVALID_VERDICT",
		"verdict must be either pass or fail",
	)
	// ErrIntelligenceCheckNotReviewable 该记录没有可评审的作品：
	// 跑测还在排队/执行中，或执行失败（超时、未配模型、没抽出 HTML）。
	ErrIntelligenceCheckNotReviewable = infraerrors.BadRequest(
		"INTELLIGENCE_CHECK_NOT_REVIEWABLE",
		"this run has no artwork to review",
	)
	// ErrIntelligenceCheckNoRedoChannel 没有可换的渠道：这个模型在别的账号上
	// 一条可用的路都没有（或者本来就只有一个账号支持它）。此时不能「换渠道重做」，
	// 只能原渠道重跑 —— 前端要据此把按钮文案说清楚，而不是给一个必然失败的入口。
	ErrIntelligenceCheckNoRedoChannel = infraerrors.BadRequest(
		"INTELLIGENCE_CHECK_NO_REDO_CHANNEL",
		"no other channel serves this model, cannot redo on another channel",
	)
	// ErrIntelligenceCheckRedoInProgress 这条记录已经有重做稿在跑（或还没结束）。
	// 拦一下：一个作品点三次重做会把三条渠道同时打满，也分不清最后以哪一份为准。
	ErrIntelligenceCheckRedoInProgress = infraerrors.Conflict(
		"INTELLIGENCE_CHECK_REDO_IN_PROGRESS",
		"a redo run for this artwork is already queued or running",
	)
	// ErrIntelligenceCheckRedoReasonTooShort 管理员改过的封禁理由太短。
	// A6 那边拉黑表单**最少 5 个字**（2026-12-22 主人交代），少于 5 个字提交过去会被拒，
	// 所以在这里先拦住，别让人以为已经提交了。
	ErrIntelligenceCheckRedoReasonTooShort = infraerrors.BadRequest(
		"INTELLIGENCE_CHECK_REDO_REASON_TOO_SHORT",
		"ban reason must be at least 5 characters",
	)
)
