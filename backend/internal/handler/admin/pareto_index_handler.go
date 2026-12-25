package admin

import (
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

// ParetoIndexHandler 管「性价比曲线」的 AA 指数数据源：
// 密钥配置、上次同步状态、以及手动同步一次。
type ParetoIndexHandler struct {
	svc *service.ParetoIndexService
}

// NewParetoIndexHandler 构造 handler。
func NewParetoIndexHandler(svc *service.ParetoIndexService) *ParetoIndexHandler {
	return &ParetoIndexHandler{svc: svc}
}

// paretoIndexSettingsDTO 是 GET 返回的配置视图；密钥只给末四位提示。
type paretoIndexSettingsDTO struct {
	HasAPIKey   bool    `json:"has_api_key"`
	APIKeyHint  string  `json:"api_key_hint"`
	SyncedAt    *string `json:"synced_at"`
	NextSyncAt  *string `json:"next_sync_at"`
	LastError   string  `json:"last_error"`
	FamilyCount int     `json:"family_count"`
	LevelCount  int     `json:"level_count"`
	FetchedAt   *string `json:"fetched_at"`
}

func toParetoIndexSettingsDTO(view service.ParetoIndexSettingsView) paretoIndexSettingsDTO {
	dto := paretoIndexSettingsDTO{
		HasAPIKey:   view.HasAPIKey,
		APIKeyHint:  view.APIKeyHint,
		LastError:   view.LastError,
		FamilyCount: view.FamilyCount,
		LevelCount:  view.LevelCount,
	}
	if view.SyncedAt != nil {
		value := view.SyncedAt.UTC().Format("2006-01-02T15:04:05Z07:00")
		dto.SyncedAt = &value
	}
	if view.NextSyncAt != nil {
		value := view.NextSyncAt.UTC().Format("2006-01-02T15:04:05Z07:00")
		dto.NextSyncAt = &value
	}
	if view.FetchedAt != nil {
		value := view.FetchedAt.UTC().Format("2006-01-02T15:04:05Z07:00")
		dto.FetchedAt = &value
	}
	return dto
}

// GetSettings 返回当前配置与同步状态。
func (h *ParetoIndexHandler) GetSettings(c *gin.Context) {
	if h == nil || h.svc == nil {
		response.InternalError(c, "PARETO_INDEX_INTERNAL: 服务未装配")
		return
	}
	view, err := h.svc.Settings(c.Request.Context())
	if err != nil {
		response.InternalError(c, "PARETO_INDEX_SETTINGS_FAILED: "+err.Error())
		return
	}
	response.Success(c, toParetoIndexSettingsDTO(view))
}

type paretoIndexSettingsInput struct {
	// APIKey 为空串 = 清除已保存的密钥；不传（nil）= 保持不变。
	APIKey *string `json:"api_key"`
}

// UpdateSettings 保存或清除 AA API Key。
func (h *ParetoIndexHandler) UpdateSettings(c *gin.Context) {
	if h == nil || h.svc == nil {
		response.InternalError(c, "PARETO_INDEX_INTERNAL: 服务未装配")
		return
	}
	var input paretoIndexSettingsInput
	if err := c.ShouldBindJSON(&input); err != nil {
		response.BadRequest(c, "PARETO_INDEX_BAD_REQUEST: 请求体不是合法的 JSON")
		return
	}
	if input.APIKey != nil {
		if err := h.svc.UpdateAPIKey(c.Request.Context(), strings.TrimSpace(*input.APIKey)); err != nil {
			response.BadRequest(c, "PARETO_INDEX_KEY_INVALID: "+err.Error())
			return
		}
	}
	view, err := h.svc.Settings(c.Request.Context())
	if err != nil {
		response.InternalError(c, "PARETO_INDEX_SETTINGS_FAILED: "+err.Error())
		return
	}
	response.Success(c, toParetoIndexSettingsDTO(view))
}

// SyncNow 立即抓一次 AA 快照。
func (h *ParetoIndexHandler) SyncNow(c *gin.Context) {
	if h == nil || h.svc == nil {
		response.InternalError(c, "PARETO_INDEX_INTERNAL: 服务未装配")
		return
	}
	snapshot, err := h.svc.SyncNow(c.Request.Context())
	if err != nil {
		response.BadRequest(c, "PARETO_INDEX_SYNC_FAILED: "+err.Error())
		return
	}
	levels := 0
	for _, family := range snapshot.Families {
		levels += len(family.Levels)
	}
	response.Success(c, gin.H{
		"family_count": len(snapshot.Families),
		"level_count":  levels,
		"fetched_at":   snapshot.FetchedAt.UTC().Format("2006-01-02T15:04:05Z07:00"),
	})
}
