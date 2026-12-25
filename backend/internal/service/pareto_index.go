package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

// 性价比曲线用的 AA（Artificial Analysis）指数快照。
//
// 管理员在「系统设置 → 性价比曲线」里填一个 AA API Key，后端每周自动抓一次；
// 也可以点「立即同步」手动抓。抓到的快照存进 settings 表，前端通过
// GET /api/v1/pareto/index 读取；没抓过时前端回落到随代码发布的静态快照。

const (
	ParetoSettingAPIKey   = "pareto.aa_api_key"
	ParetoSettingSnapshot = "pareto.index_snapshot"
	ParetoSettingSyncedAt = "pareto.index_synced_at"
	ParetoSettingSyncErr  = "pareto.index_sync_error"

	paretoAAEndpoint     = "https://artificialanalysis.ai/api/v2/language/models/free"
	paretoAAWeeklyPeriod = 7 * 24 * time.Hour
)

// ParetoIndexLevel 是某个思考等级下的一条测量。
type ParetoIndexLevel struct {
	Level       string  `json:"level"`
	Index       float64 `json:"index"`
	CostPerTask float64 `json:"costPerTask"`
	PriceIn     float64 `json:"priceIn"`
	PriceOut    float64 `json:"priceOut"`
}

// ParetoIndexFamily 是一个模型（含它的各个思考等级）。
type ParetoIndexFamily struct {
	ID      string             `json:"id"`
	Name    string             `json:"name"`
	Creator string             `json:"creator"`
	Levels  []ParetoIndexLevel `json:"levels"`
}

// ParetoIndexSnapshot 是整份快照，形状与前端 constants/paretoIndex.json 一致。
type ParetoIndexSnapshot struct {
	Source       string              `json:"source"`
	IndexVersion int                 `json:"indexVersion"`
	FetchedAt    time.Time           `json:"fetchedAt"`
	Families     []ParetoIndexFamily `json:"families"`
}

// ParetoIndexSettingsView 是给管理端看的配置视图（密钥只回显末四位）。
type ParetoIndexSettingsView struct {
	HasAPIKey   bool       `json:"has_api_key"`
	APIKeyHint  string     `json:"api_key_hint"`
	SyncedAt    *time.Time `json:"synced_at"`
	LastError   string     `json:"last_error"`
	FamilyCount int        `json:"family_count"`
	LevelCount  int        `json:"level_count"`
	FetchedAt   *time.Time `json:"fetched_at"`
	NextSyncAt  *time.Time `json:"next_sync_at"`
}

// ParetoIndexService 负责 AA 快照的存取与同步。
type ParetoIndexService struct {
	repo   SettingRepository
	client *http.Client
	now    func() time.Time
}

// NewParetoIndexService 构造服务。
func NewParetoIndexService(repo SettingRepository) *ParetoIndexService {
	return &ParetoIndexService{
		repo:   repo,
		client: &http.Client{Timeout: 30 * time.Second},
		now:    time.Now,
	}
}

// Load 读取已保存的快照；没同步过时返回 nil（前端会回落到静态文件）。
func (s *ParetoIndexService) Load(ctx context.Context) (*ParetoIndexSnapshot, error) {
	raw, err := s.repo.GetValue(ctx, ParetoSettingSnapshot)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var snapshot ParetoIndexSnapshot
	if err := json.Unmarshal([]byte(raw), &snapshot); err != nil {
		return nil, fmt.Errorf("解析 AA 快照失败: %w", err)
	}
	return &snapshot, nil
}

// Settings 返回管理端配置视图。
func (s *ParetoIndexService) Settings(ctx context.Context) (ParetoIndexSettingsView, error) {
	values, err := s.repo.GetMultiple(ctx, []string{
		ParetoSettingAPIKey, ParetoSettingSyncedAt, ParetoSettingSyncErr, ParetoSettingSnapshot,
	})
	if err != nil {
		return ParetoIndexSettingsView{}, err
	}

	view := ParetoIndexSettingsView{
		LastError: values[ParetoSettingSyncErr],
	}
	if key := strings.TrimSpace(values[ParetoSettingAPIKey]); key != "" {
		view.HasAPIKey = true
		if len(key) <= 4 {
			view.APIKeyHint = strings.Repeat("*", len(key))
		} else {
			view.APIKeyHint = strings.Repeat("*", 6) + key[len(key)-4:]
		}
	}
	if synced := strings.TrimSpace(values[ParetoSettingSyncedAt]); synced != "" {
		if parsed, parseErr := time.Parse(time.RFC3339, synced); parseErr == nil {
			view.SyncedAt = &parsed
		}
	}
	if raw := strings.TrimSpace(values[ParetoSettingSnapshot]); raw != "" {
		var snapshot ParetoIndexSnapshot
		if json.Unmarshal([]byte(raw), &snapshot) == nil {
			view.FamilyCount = len(snapshot.Families)
			for _, family := range snapshot.Families {
				view.LevelCount += len(family.Levels)
			}
			fetched := snapshot.FetchedAt
			view.FetchedAt = &fetched
		}
	}
	if view.HasAPIKey && view.SyncedAt != nil {
		next := view.SyncedAt.Add(paretoAAWeeklyPeriod)
		view.NextSyncAt = &next
	}
	return view, nil
}

// UpdateAPIKey 保存或清除 AA API Key（空字符串 = 清除）。
func (s *ParetoIndexService) UpdateAPIKey(ctx context.Context, apiKey string) error {
	key := strings.TrimSpace(apiKey)
	if key == "" {
		return s.repo.Set(ctx, ParetoSettingAPIKey, "")
	}
	if len(key) < 8 {
		return errors.New("API Key 太短")
	}
	return s.repo.Set(ctx, ParetoSettingAPIKey, key)
}

// APIKey 读取保存的密钥。
func (s *ParetoIndexService) APIKey(ctx context.Context) (string, error) {
	value, err := s.repo.GetValue(ctx, ParetoSettingAPIKey)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(value), nil
}

// SyncNow 立即抓一次 AA 并落库。
func (s *ParetoIndexService) SyncNow(ctx context.Context) (*ParetoIndexSnapshot, error) {
	apiKey, err := s.APIKey(ctx)
	if err != nil {
		return nil, err
	}
	if apiKey == "" {
		return nil, errors.New("还没有配置 AA API Key")
	}

	snapshot, fetchErr := s.fetchFromAA(ctx, apiKey)
	if fetchErr != nil {
		_ = s.repo.Set(ctx, ParetoSettingSyncErr, fetchErr.Error())
		return nil, fetchErr
	}

	payload, err := json.Marshal(snapshot)
	if err != nil {
		return nil, err
	}
	syncedAt := s.now().UTC().Format(time.RFC3339)
	if err := s.repo.SetMultiple(ctx, map[string]string{
		ParetoSettingSnapshot: string(payload),
		ParetoSettingSyncedAt: syncedAt,
		ParetoSettingSyncErr:  "",
	}); err != nil {
		return nil, err
	}
	return snapshot, nil
}

// SyncIfDue 在「已配置密钥 + 距上次同步超过 7 天」时同步一次，供后台定时任务调用。
func (s *ParetoIndexService) SyncIfDue(ctx context.Context) error {
	view, err := s.Settings(ctx)
	if err != nil {
		return err
	}
	if !view.HasAPIKey {
		return nil
	}
	if view.SyncedAt != nil && s.now().Sub(*view.SyncedAt) < paretoAAWeeklyPeriod {
		return nil
	}
	_, err = s.SyncNow(ctx)
	return err
}

// StartWeeklySync 起一个后台协程，每小时检查一次是否到了该同步的时间。
func (s *ParetoIndexService) StartWeeklySync(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		// 启动后先等一分钟，避免和首屏请求抢资源
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Minute):
		}
		for {
			if err := s.SyncIfDue(ctx); err == nil {
				// 成功或不需要同步
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

// ---- AA 接口 ----

type paretoAAItem struct {
	Name        string `json:"name"`
	Slug        string `json:"slug"`
	ModelCreator struct {
		Name string `json:"name"`
	} `json:"model_creator"`
	Evaluations struct {
		IntelligenceIndex *float64 `json:"artificial_analysis_intelligence_index"`
	} `json:"evaluations"`
	CostIndex struct {
		CostPerTask struct {
			TotalCost *float64 `json:"total_cost"`
		} `json:"cost_per_task"`
	} `json:"artificial_analysis_intelligence_index_cost"`
	Pricing struct {
		Input  *float64 `json:"price_1m_input_tokens"`
		Output *float64 `json:"price_1m_output_tokens"`
	} `json:"pricing"`
}

type paretoAAResponse struct {
	Data          []paretoAAItem `json:"data"`
	IndexVersion  int            `json:"intelligence_index_version"`
	Pagination    struct {
		HasMore bool `json:"has_more"`
	} `json:"pagination"`
}

// paretoLevelOrder 决定同一模型多个等级的输出顺序。
var paretoLevelOrder = []string{"non-reasoning", "minimal", "low", "medium", "high", "xhigh", "max"}

func (s *ParetoIndexService) fetchFromAA(ctx context.Context, apiKey string) (*ParetoIndexSnapshot, error) {
	items := make([]paretoAAItem, 0, 256)
	indexVersion := 0
	for page := 1; page <= 20; page++ {
		url := fmt.Sprintf("%s?page=%d", paretoAAEndpoint, page)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("x-api-key", apiKey)
		req.Header.Set("accept", "application/json")
		resp, err := s.client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("请求 AA 失败: %w", err)
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if readErr != nil {
			return nil, readErr
		}
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("AA 接口返回 %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
		}
		var payload paretoAAResponse
		if err := json.Unmarshal(body, &payload); err != nil {
			return nil, fmt.Errorf("解析 AA 响应失败: %w", err)
		}
		if payload.IndexVersion > 0 {
			indexVersion = payload.IndexVersion
		}
		items = append(items, payload.Data...)
		if !payload.Pagination.HasMore {
			break
		}
	}

	snapshot, err := buildParetoSnapshot(items, indexVersion, s.now())
	if err != nil {
		return nil, err
	}
	return snapshot, nil
}

// buildParetoSnapshot 把 AA 的「一条记录 = 一个模型的某个等级」折叠成「模型 → 等级列表」。
func buildParetoSnapshot(items []paretoAAItem, indexVersion int, fetchedAt time.Time) (*ParetoIndexSnapshot, error) {
	type family struct {
		id      string
		name    string
		creator string
		levels  map[string]ParetoIndexLevel
	}
	families := map[string]*family{}

	for _, item := range items {
		level := normalizeParetoLevel(item)
		if level == nil {
			continue
		}
		base, effort := splitParetoModelName(item.Name)
		level.Level = effort
		creator := item.ModelCreator.Name
		key := creator + "::" + base
		entry, ok := families[key]
		if !ok {
			entry = &family{id: slugifyPareto(base), name: base, creator: creator, levels: map[string]ParetoIndexLevel{}}
			families[key] = entry
		}
		if current, exists := entry.levels[effort]; !exists || level.Index > current.Index {
			entry.levels[effort] = *level
		}
	}

	if len(families) == 0 {
		return nil, errors.New("AA 返回 0 个可用模型，保留原快照")
	}

	order := map[string]int{}
	for i, name := range paretoLevelOrder {
		order[name] = i
	}

	out := make([]ParetoIndexFamily, 0, len(families))
	for _, entry := range families {
		levels := make([]ParetoIndexLevel, 0, len(entry.levels))
		for _, level := range entry.levels {
			levels = append(levels, level)
		}
		sort.Slice(levels, func(i, j int) bool {
			return order[levels[i].Level] < order[levels[j].Level]
		})
		out = append(out, ParetoIndexFamily{ID: entry.id, Name: entry.name, Creator: entry.creator, Levels: levels})
	}

	sort.Slice(out, func(i, j int) bool {
		return topParetoIndex(out[i]) > topParetoIndex(out[j])
	})

	return &ParetoIndexSnapshot{
		Source:       "aa",
		IndexVersion: indexVersion,
		FetchedAt:    fetchedAt.UTC(),
		Families:     out,
	}, nil
}

func normalizeParetoLevel(item paretoAAItem) *ParetoIndexLevel {
	if item.Evaluations.IntelligenceIndex == nil || *item.Evaluations.IntelligenceIndex <= 0 {
		return nil
	}
	if item.CostIndex.CostPerTask.TotalCost == nil || *item.CostIndex.CostPerTask.TotalCost <= 0 {
		return nil
	}
	if item.Pricing.Input == nil || item.Pricing.Output == nil {
		return nil
	}
	return &ParetoIndexLevel{
		Level:       "",
		Index:       *item.Evaluations.IntelligenceIndex,
		CostPerTask: *item.CostIndex.CostPerTask.TotalCost,
		PriceIn:     *item.Pricing.Input,
		PriceOut:    *item.Pricing.Output,
	}
}

// splitParetoModelName 把 "GPT-6.3 Astra (High, Default Fallback)" 拆成基础名与等级。
func splitParetoModelName(name string) (string, string) {
	trimmed := strings.TrimSpace(name)
	open := strings.LastIndex(trimmed, "(")
	if open < 0 || !strings.HasSuffix(trimmed, ")") {
		return trimmed, "default"
	}
	base := strings.TrimSpace(trimmed[:open])
	inner := strings.TrimSpace(strings.TrimSuffix(trimmed[open+1:], ")"))
	first := strings.Split(inner, ",")[0]
	return base, strings.ToLower(strings.TrimSpace(first))
}

func slugifyPareto(value string) string {
	var builder strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(value) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			builder.WriteRune(r)
			lastDash = false
			continue
		}
		if !lastDash {
			builder.WriteByte('-')
			lastDash = true
		}
	}
	return strings.Trim(builder.String(), "-")
}

func topParetoIndex(family ParetoIndexFamily) float64 {
	best := 0.0
	for _, level := range family.Levels {
		if level.Index > best {
			best = level.Index
		}
	}
	return best
}
