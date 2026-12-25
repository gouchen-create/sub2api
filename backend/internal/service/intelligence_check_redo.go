package service

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
)

// 智力检测「重做」= 换一条渠道把同一道题重新生成一遍（2026-12-22 主人要求）。
//
// 整件事分两步，刻意拆成两个接口：
//  1. BuildRedoPlan —— 只读。算出「原渠道 → 换到哪条渠道」以及一份 3~5 条的
//     拉黑理由草稿。管理员在弹框里看到的就是它，改完再提交。
//  2. StartRedoRun —— 写。按管理员确认后的理由，在新渠道上建一条 queued 记录，
//     并记下 parent_run_id（这是哪一份稿子被重做的）与 redo_round（第几轮）。
//
// 三条硬规矩：
//   - **绝不自动去 A6 提交拉黑**：理由原文只落库 + 交给管理员带走。
//     拉黑是不可逆的外部动作，平台里只生成证据，不替人扣扳机。
//   - **换渠道必须真的换**：同账号重跑不叫换渠道（那还是同一条上游链路，
//     复核不出渠道问题）；找不到别的渠道就明确报错，不退化成「同账号重跑」。
//   - **门槛与评审一致**：只有已经有作品、或明确执行失败的记录才谈得上「不满意」。

// IntelligenceCheckRedoPlan 是「重做」弹框要的全部信息（只读快照）。
type IntelligenceCheckRedoPlan struct {
	// RunID 被重做的那一次跑测。
	RunID int64
	// FromAccountID / FromAccountName / FromPlatform 原渠道。
	FromAccountID   int64
	FromAccountName string
	FromPlatform    string
	// ToAccountID / ToAccountName / ToPlatform 将要换到的渠道。
	ToAccountID   int64
	ToAccountName string
	ToPlatform    string
	// SourceModelID 原稿用的模型；TargetModelID 换渠道之后实际要请求的模型。
	//
	// 为什么两个都要给：这个平台上「一个模型基本只挂在一个账号上」（2026-12-22 实测：
	// 7 个启用智力检测的账号里，每个模型名只出现在一个账号的 model_mapping 里），
	// 所以真正的「换渠道」只能换到另一家上游 —— 那就必然连带换模型。
	// 弹框里必须把「原来的模型 → 换到哪家的哪个模型」摆出来，否则管理员会以为
	// 换的只是同一条链路，生成出来的作品对不上账。
	SourceModelID string
	TargetModelID string
	// ChannelSwitched 是否真的换了渠道（false 只出现在「同账号不可换」的兜底里）。
	ChannelSwitched bool
	// ReasoningEffort 这次要用的强度（沿用原跑测）。
	ReasoningEffort string
	// Reasons 3~5 条拉黑理由草稿（管理员可编辑）。
	Reasons []string
	// ReasonOptions 可选的拉黑原因（六句，顺序固定）。
	//
	// 2026-12-22 18:3x 主人：「拉黑原因不是说让我自己选吗」—— 所以弹框里要能**挑**，
	// 不是只给一份自动生成的草稿让他改。这六句就是 BanReasonTag* 常量，在这里原样下发，
	// 前端只负责渲染按钮，不在 TypeScript 里再抄一份（抄了迟早对不上）。
	ReasonOptions []string
	// SuggestedReason 按这条记录的实际情况推荐的那一句（对应 tag 的完整拼装结果）。
	// 弹框默认选中它，管理员可以改成别的。
	SuggestedReason string
	// ReasonText Reasons 拼好的整段文本，前端直接塞进输入框。
	ReasonText string
	// NextRedoRound 这一份稿子将被重做成第几轮。
	NextRedoRound int
}

// intelligenceCheckRedoReasonLimit 理由条数的上下限。
// 主人原话「三到五个即可」：少于三条说不清问题，多于五条写进 A6 的输入框会被截。
const (
	intelligenceCheckRedoReasonMin = 3
	intelligenceCheckRedoReasonMax = 5
)

// intelligenceCheckRedoReasonMinRunes 封禁理由的最短长度（按「字」算，中文一个字算 1）。
//
// 2026-12-22 主人：「拉黑最低要5个字」—— A6 的拉黑表单最少收 5 个字，短了提交不进去。
// 所以这条限制要在**我们这边**先拦住：管理员把草稿删成「不行」两个字就点提交的话，
// 他以为已经留好证据了，A6 那边其实什么都没收到。
const intelligenceCheckRedoReasonMinRunes = 5

// intelligenceCheckRedoSiblingWindow 统计「同账号同模型最近表现」的时间窗。
const intelligenceCheckRedoSiblingWindow = 7 * 24 * time.Hour

// BuildRedoPlan 算「换到哪条渠道 + 拉黑理由写什么」。只读，不发任何上游请求。
func (s *IntelligenceCheckService) BuildRedoPlan(ctx context.Context, runID int64) (*IntelligenceCheckRedoPlan, error) {
	run, from, err := s.loadRedoSource(ctx, runID)
	if err != nil {
		return nil, err
	}
	target, err := s.pickRedoChannel(ctx, from, strings.TrimSpace(run.ModelID))
	if err != nil {
		return nil, err
	}
	reasons := s.buildRedoReasons(ctx, run, from, target)
	return s.newRedoPlan(run, from, target, reasons, run.RedoRound+1), nil
}

// BanReasonOptions 可选的拉黑原因（六句，顺序固定：模型/超时/截断/无作品/中断/兜底）。
//
// 2026-12-22 主人：「拉黑原因不是说让我自己选吗」—— 弹框里按这个顺序摆成按钮，
// 管理员挑一个（或多个）再提交。这里是**唯一**的清单来源，前端不再抄一份。
func BanReasonOptions() []string {
	return []string{
		BanReasonTagModelDegraded,
		BanReasonTagTimeout,
		BanReasonTagTruncated,
		BanReasonTagNoArtifact,
		BanReasonTagInterrupted,
		BanReasonTagRejected,
	}
}

// newRedoPlan 把「原渠道 + 目标渠道 + 理由」装成计划（Build 与 Start 共用，字段不会两边跑偏）。
func (s *IntelligenceCheckService) newRedoPlan(
	run *IntelligenceCheckRun,
	from *Account,
	target intelligenceCheckRedoTarget,
	reasons []string,
	nextRound int,
) *IntelligenceCheckRedoPlan {
	reasonText := strings.Join(reasons, "\n")
	return &IntelligenceCheckRedoPlan{
		RunID:           run.ID,
		FromAccountID:   from.ID,
		FromAccountName: strings.TrimSpace(from.Name),
		FromPlatform:    from.Platform,
		ToAccountID:     target.account.ID,
		ToAccountName:   strings.TrimSpace(target.account.Name),
		ToPlatform:      target.account.Platform,
		SourceModelID:   strings.TrimSpace(run.ModelID),
		TargetModelID:   target.model,
		ChannelSwitched: target.account.ID != from.ID,
		ReasoningEffort: run.ReasoningEffort,
		Reasons:         reasons,
		ReasonOptions:   BanReasonOptions(),
		SuggestedReason: intelligenceCheckRedoHeadline(run),
		ReasonText:      reasonText,
		NextRedoRound:   nextRound,
	}
}

// StartRedoRun 建一条「重做」记录（queued）。真正的跑测由 handler 在后台执行。
//
// 返回新的 run 和这次用的计划（前端拿它去说「换到了哪条渠道、哪个模型」）。
func (s *IntelligenceCheckService) StartRedoRun(
	ctx context.Context, runID int64, reason string,
) (*IntelligenceCheckRun, *IntelligenceCheckRedoPlan, error) {
	run, from, err := s.loadRedoSource(ctx, runID)
	if err != nil {
		return nil, nil, err
	}
	target, err := s.pickRedoChannel(ctx, from, strings.TrimSpace(run.ModelID))
	if err != nil {
		return nil, nil, err
	}
	// 同一条稿子只允许一个在途的重做：否则几条渠道同时被打满，也说不清以哪份为准。
	if inFlight, err := s.hasRedoInFlight(ctx, run.ID); err != nil {
		return nil, nil, err
	} else if inFlight {
		return nil, nil, ErrIntelligenceCheckRedoInProgress
	}

	reasons := s.buildRedoReasons(ctx, run, from, target)
	trimmed := strings.TrimSpace(reason)
	switch {
	case trimmed == "":
		// 管理员把框清空也允许提交：「我不想写理由」不该拦住重做本身。
		// 落库时退回自动草稿，保证这条记录永远带着一份可追溯的说明。
		trimmed = strings.Join(reasons, "\n")
	case len([]rune(trimmed)) < intelligenceCheckRedoReasonMinRunes:
		// 1~4 个字：A6 那边收不了，必须拦住（2026-12-22 主人：拉黑最低要 5 个字）。
		return nil, nil, ErrIntelligenceCheckRedoReasonTooShort
	}

	parentID := run.ID
	child := &IntelligenceCheckRun{
		AccountID:     target.account.ID,
		TriggerSource: IntelligenceCheckTriggerManual,
		// 模型跟着目标渠道走：这个平台上每个模型基本只挂在一个账号上，
		// 换了渠道还硬发原模型名，上游只会回「模型不存在」，重做必然失败。
		ModelID:         target.model,
		ReasoningEffort: run.ReasoningEffort,
		PromptVariant:   run.PromptVariant,
		Status:          IntelligenceCheckStatusQueued,
		Verdict:         IntelligenceCheckVerdictUnknown,
		StartedAt:       time.Now(),
		ParentRunID:     &parentID,
		RedoReason:      trimmed,
		RedoRound:       run.RedoRound + 1,
	}
	created, err := s.runRepo.Create(ctx, child)
	if err != nil {
		return nil, nil, err
	}
	plan := s.newRedoPlan(run, from, target, reasons, created.RedoRound)
	plan.ReasonText = trimmed
	return created, plan, nil
}

// loadRedoSource 读出「被重做的那一次跑测 + 它所在的账号」，并做准入判断。
func (s *IntelligenceCheckService) loadRedoSource(ctx context.Context, runID int64) (*IntelligenceCheckRun, *Account, error) {
	if s == nil || s.runRepo == nil || s.accountRepo == nil {
		return nil, nil, fmt.Errorf("intelligence check redo is not configured")
	}
	if runID <= 0 {
		return nil, nil, sql.ErrNoRows
	}
	run, err := s.runRepo.GetByID(ctx, runID)
	if err != nil {
		return nil, nil, err
	}
	// 还在排队 / 跑测中的记录没有「满意不满意」这回事 —— 等它出结果。
	if run.Status == IntelligenceCheckStatusQueued || run.Status == IntelligenceCheckStatusRunning {
		return nil, nil, ErrIntelligenceCheckRedoInProgress
	}
	switch run.Status {
	case IntelligenceCheckStatusCompleted, IntelligenceCheckStatusFailed,
		IntelligenceCheckStatusCancelled, IntelligenceCheckStatusInterrupted:
		// 这四种都可以重做：出稿不满意（completed）、压根没出稿（failed/…）都值得换条路再试。
	default:
		return nil, nil, ErrIntelligenceCheckNotReviewable
	}
	account, err := s.accountRepo.GetByID(ctx, run.AccountID)
	if err != nil {
		return nil, nil, err
	}
	if account == nil {
		return nil, nil, sql.ErrNoRows
	}
	return run, account, nil
}

// hasRedoInFlight 这条例子的重做稿还在排队 / 跑测中吗。
func (s *IntelligenceCheckService) hasRedoInFlight(ctx context.Context, parentRunID int64) (bool, error) {
	filter := IntelligenceCheckRunFilter{
		// 只按时间窗兜一下范围，再在内存里按 parent_run_id 过滤：
		// 仓储接口没有「按父记录查子记录」这个方法，而重做稿永远不会是很久以前的
		// （一天最多几十条），不值得为它扩接口。
		Since: intelligenceCheckPtrTime(time.Now().Add(-intelligenceCheckRedoSiblingWindow)),
		Limit: 200,
	}
	runs, _, err := s.runRepo.List(ctx, filter)
	if err != nil {
		return false, err
	}
	for _, item := range runs {
		if item.ParentRunID == nil || *item.ParentRunID != parentRunID {
			continue
		}
		if item.Status == IntelligenceCheckStatusQueued || item.Status == IntelligenceCheckStatusRunning {
			return true, nil
		}
	}
	return false, nil
}

// intelligenceCheckRedoTarget 换渠道的结果：换到哪个账号、发哪个模型。
type intelligenceCheckRedoTarget struct {
	account *Account
	model   string
}

// pickRedoChannel 挑「换到哪条渠道、发哪个模型」。
//
// 这里有个平台实测事实（2026-12-22 查生产库确认）：
// **每个模型名只出现在一个账号的 model_mapping 里**，7 个启用智力检测的账号
// （claude / glm / deepseek / gemini / grok / qwen / openai）里没有第二个账号能跑同一个模型。
// 所以「换渠道」在这个平台上必然等于「换到另一家上游 + 换一个模型跑同一道题」——
// 只换账号不换模型的路根本不存在（上游会回「模型不存在」）。
//
// 选择顺序（越靠前越优先）：
//  1. 同平台 + 明确把这个模型写进 model_mapping 的启用账号（模型不变，最干净）；
//  2. 同平台 + 没有任何 model_mapping（= 不限制模型）的启用账号（模型不变）；
//  3. 别的平台/别的账号：优先启用了智力检测的，取它「最近一次跑测成功过的模型」，
//     没有历史就用它 model_mapping 里排序后的第一个 —— 保证每次算出来的目标一样；
//  4. 一个都挑不出来（全平台只有这一个账号）→ ErrIntelligenceCheckNoRedoChannel。
func (s *IntelligenceCheckService) pickRedoChannel(
	ctx context.Context, from *Account, model string,
) (intelligenceCheckRedoTarget, error) {
	if from == nil {
		return intelligenceCheckRedoTarget{}, ErrIntelligenceCheckNoRedoChannel
	}
	model = strings.TrimSpace(model)

	// 第 1、2 级只看同平台：模型可以原样沿用，是最接近「只换渠道」的换法。
	samePlatform, err := s.accountRepo.ListByPlatform(ctx, from.Platform)
	if err != nil {
		return intelligenceCheckRedoTarget{}, err
	}
	explicit := make([]Account, 0, 2)
	unrestricted := make([]Account, 0, 2)
	for i := range samePlatform {
		acc := samePlatform[i]
		if acc.ID <= 0 || acc.ID == from.ID || !acc.IsActive() {
			continue
		}
		mapping := acc.GetModelMapping()
		if len(mapping) == 0 {
			unrestricted = append(unrestricted, acc)
			continue
		}
		if model != "" {
			if _, ok := mapping[model]; ok {
				explicit = append(explicit, acc)
			}
		}
	}
	// 各自按 id 升序：同一份数据每次算出来的目标渠道必须一样，
	// 否则管理员两次点开弹框会看到两个不同的「换到哪条」。
	sort.Slice(explicit, func(i, j int) bool { return explicit[i].ID < explicit[j].ID })
	sort.Slice(unrestricted, func(i, j int) bool { return unrestricted[i].ID < unrestricted[j].ID })
	if len(explicit) > 0 {
		return intelligenceCheckRedoTarget{account: &explicit[0], model: model}, nil
	}
	if len(unrestricted) > 0 {
		return intelligenceCheckRedoTarget{account: &unrestricted[0], model: model}, nil
	}

	// 第 3 级：换到别的上游。这里必须连模型一起换。
	crossPlatform, err := s.pickCrossPlatformRedoTarget(ctx, from)
	if err != nil {
		return intelligenceCheckRedoTarget{}, err
	}
	return crossPlatform, nil
}

// pickCrossPlatformRedoTarget 第 3 级：在别的账号里挑一个「最近真的出过稿」的渠道。
//
// 排序规则（确定性优先，不允许每次点开弹框给出不同答案）：
//  1. 最近一条**执行成功**的跑测更新的排前面 —— 那是「现在确实能出稿」的渠道；
//  2. 都差不多时，启用了智力检测的排前面（它本来就在跑同一道题，有据可查）；
//  3. 还平就按账号 id 升序。
//
// 模型取「那条最近成功跑测用的模型」：它在这个账号上真的被跑通过，不是猜的。
// 一条成功记录都没有时才退回它 model_mapping 里排序后的第一个。
func (s *IntelligenceCheckService) pickCrossPlatformRedoTarget(
	ctx context.Context, from *Account,
) (intelligenceCheckRedoTarget, error) {
	accounts, err := s.accountRepo.ListActive(ctx)
	if err != nil {
		return intelligenceCheckRedoTarget{}, err
	}
	candidates := make([]Account, 0, len(accounts))
	for i := range accounts {
		acc := accounts[i]
		if acc.ID <= 0 || acc.ID == from.ID || !acc.IsActive() {
			continue
		}
		if len(acc.GetModelMapping()) == 0 {
			// 不限模型的账号在别的平台上会被瞎试，跳过：重做要的是「能出稿的另一条路」。
			continue
		}
		candidates = append(candidates, acc)
	}
	if len(candidates) == 0 {
		return intelligenceCheckRedoTarget{}, ErrIntelligenceCheckNoRedoChannel
	}

	// 一次查询拿到「这些账号最近的完成跑测」（List 按 created_at 倒序，
	// 所以每个账号第一次出现的那条就是它最近的一条）。
	latestByAccount := make(map[int64]*IntelligenceCheckRun, len(candidates))
	modelByAccount := make(map[int64]string, len(candidates))
	if s.runRepo != nil {
		ids := make([]int64, 0, len(candidates))
		for i := range candidates {
			ids = append(ids, candidates[i].ID)
		}
		filter := IntelligenceCheckRunFilter{
			AccountIDs: ids,
			Status:     IntelligenceCheckStatusCompleted,
			Since:      intelligenceCheckPtrTime(time.Now().Add(-intelligenceCheckRedoSiblingWindow)),
			Limit:      200,
		}
		if runs, _, err := s.runRepo.List(ctx, filter); err == nil {
			for _, run := range runs {
				if _, seen := latestByAccount[run.AccountID]; seen {
					continue
				}
				latestByAccount[run.AccountID] = run
				if name := strings.TrimSpace(run.ModelID); name != "" {
					modelByAccount[run.AccountID] = name
				}
			}
		}
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		left, right := candidates[i], candidates[j]
		li, liOK := latestByAccount[left.ID]
		ri, riOK := latestByAccount[right.ID]
		if liOK != riOK {
			return liOK // 最近出过稿的排前面
		}
		if liOK && riOK && !li.CreatedAt.Equal(ri.CreatedAt) {
			return li.CreatedAt.After(ri.CreatedAt)
		}
		if l, r := intelligenceCheckEnabled(left), intelligenceCheckEnabled(right); l != r {
			return l
		}
		return left.ID < right.ID
	})

	for i := range candidates {
		acc := &candidates[i]
		model := strings.TrimSpace(modelByAccount[acc.ID])
		if model == "" {
			model = s.redoTargetModelFor(ctx, acc)
		}
		if model == "" {
			continue
		}
		return intelligenceCheckRedoTarget{account: acc, model: model}, nil
	}
	return intelligenceCheckRedoTarget{}, ErrIntelligenceCheckNoRedoChannel
}

// redoTargetModelFor 这个账号上「换渠道重做」该发哪个模型。
//
// 先看它最近一次跑测成功用的是哪个模型（有作品 = 证明能出稿），
// 没有历史就用 model_mapping 里排序后的第一个（确定性优先，不随机）。
func (s *IntelligenceCheckService) redoTargetModelFor(ctx context.Context, acc *Account) string {
	if acc == nil {
		return ""
	}
	if s.runRepo != nil {
		filter := IntelligenceCheckRunFilter{
			AccountIDs: []int64{acc.ID},
			Status:     IntelligenceCheckStatusCompleted,
			Limit:      5,
		}
		if runs, _, err := s.runRepo.List(ctx, filter); err == nil {
			for _, run := range runs {
				if name := strings.TrimSpace(run.ModelID); name != "" {
					return name
				}
			}
		}
	}
	mapping := acc.GetModelMapping()
	names := make([]string, 0, len(mapping))
	for name := range mapping {
		names = append(names, name)
	}
	sort.Strings(names)
	if len(names) == 0 {
		return ""
	}
	return names[0]
}

// intelligenceCheckEnabled 账号级智力检测开关（extra.intelligence_check_enabled）。
func intelligenceCheckEnabled(acc Account) bool {
	if acc.Extra == nil {
		return false
	}
	enabled, ok := acc.Extra["intelligence_check_enabled"].(bool)
	return ok && enabled
}

// buildRedoReasons 生成拉黑理由草稿（3~5 条）。
//
// 每条都必须是**已经发生的事实**，不写推测：这份文本会被管理员直接贴到 A6 的拉黑理由里，
// 里面出现一句我们猜的话，就是在拿别人的账号信誉赌。
func (s *IntelligenceCheckService) buildRedoReasons(
	ctx context.Context, run *IntelligenceCheckRun, from *Account, target intelligenceCheckRedoTarget,
) []string {
	reasons := make([]string, 0, intelligenceCheckRedoReasonMax)

	// ① 这一次到底哪里不合格（评审结论 / 执行失败各说各的）。
	reasons = append(reasons, intelligenceCheckRedoHeadline(run))

	// ② 同一账号、同一模型近 7 天的表现（有样本才写，避免一条记录也拿来当规律）。
	if stats, ok := s.redoSiblingStats(ctx, run); ok {
		reasons = append(reasons, stats)
	}

	// ③ 耗时异常才写：比同模型近 7 天平均慢 30% 以上才提，否则不提。
	if latency, ok := s.redoLatencyOutlier(ctx, run); ok {
		reasons = append(reasons, latency)
	}

	// ④ 执行失败时把上游原话带上（截断），这是最硬的证据。
	if tail := intelligenceCheckRedoErrorTail(run); tail != "" {
		reasons = append(reasons, tail)
	}

	// ⑤ 换渠道这件事本身要留在理由里：说明我们已经复核过，不是一次孤例就拉黑。
	// 连带把「换到哪家的哪个模型」写清楚 —— 换渠道之后模型通常会变（每个模型只挂一条渠道），
	// 不写清楚以后没人能对上这份复检稿到底是谁出的。
	if target.account != nil {
		line := fmt.Sprintf("已换渠道复检：同一题改由渠道「%s」重新生成",
			strings.TrimSpace(target.account.Name))
		if sourceModel := strings.TrimSpace(run.ModelID); sourceModel != "" &&
			target.model != "" && target.model != sourceModel {
			line += fmt.Sprintf("（模型 %s → %s），用于确认是否为原渠道自身的问题", sourceModel, target.model)
		} else {
			line += "，用于确认是否为该渠道自身问题"
		}
		reasons = append(reasons, line)
	}

	// 不足三条时补中性事实（作品体积 / 时间），保证 A6 那边看到的是一份完整说明。
	if len(reasons) < intelligenceCheckRedoReasonMin {
		reasons = append(reasons, fmt.Sprintf("原渠道「%s」本次记录 run #%d，%s",
			strings.TrimSpace(from.Name), run.ID, run.CreatedAt.In(timezone.Location()).Format("2006-01-02 15:04")))
	}
	if len(reasons) < intelligenceCheckRedoReasonMin && run.HTMLBytes > 0 {
		reasons = append(reasons, fmt.Sprintf("作品体积 %d 字节，已留档可复核", run.HTMLBytes))
	}
	if len(reasons) > intelligenceCheckRedoReasonMax {
		reasons = reasons[:intelligenceCheckRedoReasonMax]
	}
	return reasons
}

// intelligenceCheckRedoHeadline 第一条：这次为什么被判「不满意」。
//
// 2026-12-22 起与「禁用渠道时写的那句封禁理由」共用同一套标签（见
// intelligenceCheckBanReasonTag）：弹框里的草稿、账号上留下的理由、以后贴到 A6 的表单，
// 三处说的是同一句话，管理员不会读成两件事。唯一例外是「评审已通过却要重做」——
// 那不是降智，是复核推翻了原结论，单独说清楚。
func intelligenceCheckRedoHeadline(run *IntelligenceCheckRun) string {
	if run == nil {
		return BanReasonTagRejected
	}
	if run.Status == IntelligenceCheckStatusCompleted && run.Verdict == IntelligenceCheckVerdictPass {
		return "复核发现作品仍有明显缺陷，人工评审结论需要推翻重做"
	}
	// 与封禁理由共用同一个拼装器：detail 为空时只输出标签，不会留个孤零零的冒号。
	return intelligenceCheckBanReasonHeadline(run)
}

// redoSiblingStats 同账号 + 同模型近 7 天的通过 / 不通过 / 执行失败分布。
func (s *IntelligenceCheckService) redoSiblingStats(ctx context.Context, run *IntelligenceCheckRun) (string, bool) {
	if s == nil || s.runRepo == nil || run == nil || run.AccountID <= 0 {
		return "", false
	}
	filter := IntelligenceCheckRunFilter{
		AccountIDs: []int64{run.AccountID},
		ModelID:    strings.TrimSpace(run.ModelID),
		Since:      intelligenceCheckPtrTime(time.Now().Add(-intelligenceCheckRedoSiblingWindow)),
		Limit:      200,
	}
	runs, _, err := s.runRepo.List(ctx, filter)
	if err != nil || len(runs) == 0 {
		return "", false
	}
	var passed, failed, pending, ranFailed int
	for _, item := range runs {
		switch {
		case item.Status == IntelligenceCheckStatusCompleted && item.Verdict == IntelligenceCheckVerdictPass:
			passed++
		case item.Status == IntelligenceCheckStatusCompleted && item.Verdict == IntelligenceCheckVerdictFail:
			failed++
		case item.Status == IntelligenceCheckStatusCompleted:
			// 出稿了但还没人评审。必须单列：不列的话「跑测 7 次 / 通过 0 / 不通过 0」
			// 会被读成「7 次全废」，而实际是 7 次都在等他评审。
			pending++
		case item.Status != IntelligenceCheckStatusCompleted:
			ranFailed++
		}
	}
	if len(runs) < 2 {
		// 只有一条记录时「近 7 天表现」不构成规律，不写。
		return "", false
	}
	return fmt.Sprintf("同账号同模型近 7 天跑测 %d 次：评审通过 %d 次、不通过 %d 次、待评审 %d 次、执行失败 %d 次",
		len(runs), passed, failed, pending, ranFailed), true
}

// redoLatencyOutlier 本次耗时是否显著高于同账号同模型近 7 天的平均（≥30% 才算）。
func (s *IntelligenceCheckService) redoLatencyOutlier(ctx context.Context, run *IntelligenceCheckRun) (string, bool) {
	if s == nil || s.runRepo == nil || run == nil || run.LatencyMs <= 0 {
		return "", false
	}
	filter := IntelligenceCheckRunFilter{
		AccountIDs: []int64{run.AccountID},
		ModelID:    strings.TrimSpace(run.ModelID),
		Status:     IntelligenceCheckStatusCompleted,
		Since:      intelligenceCheckPtrTime(time.Now().Add(-intelligenceCheckRedoSiblingWindow)),
		Limit:      200,
	}
	runs, _, err := s.runRepo.List(ctx, filter)
	if err != nil || len(runs) < 3 {
		return "", false
	}
	var sum int64
	var n int64
	for _, item := range runs {
		if item.LatencyMs <= 0 || item.ID == run.ID {
			continue
		}
		sum += item.LatencyMs
		n++
	}
	if n == 0 {
		return "", false
	}
	avg := float64(sum) / float64(n)
	if avg <= 0 || float64(run.LatencyMs) < avg*1.3 {
		return "", false
	}
	return fmt.Sprintf("本次耗时 %.1fs，比同模型近 7 天平均 %.1fs 慢 %.0f%%",
		float64(run.LatencyMs)/1000, avg/1000, (float64(run.LatencyMs)/avg-1)*100), true
}

// intelligenceCheckRedoErrorTail 执行失败时附上上游原话（截断到 120 字）。
func intelligenceCheckRedoErrorTail(run *IntelligenceCheckRun) string {
	if run == nil || run.Status == IntelligenceCheckStatusCompleted {
		return ""
	}
	msg := strings.TrimSpace(run.ErrorMessage)
	if msg == "" {
		return ""
	}
	if len([]rune(msg)) > 120 {
		msg = string([]rune(msg)[:120]) + "…"
	}
	return "上游原始报错：" + msg
}

// intelligenceCheckPtrTime 取时间指针（仓储的过滤条件要 *time.Time）。
func intelligenceCheckPtrTime(t time.Time) *time.Time { return &t }
