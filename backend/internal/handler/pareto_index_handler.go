package handler

import (
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

// ParetoIndexHandler 把后台同步下来的 AA 快照发给性价比曲线页面。
// 没有同步过时返回 data=null，前端回落到随代码发布的静态快照。
type ParetoIndexHandler struct {
	svc *service.ParetoIndexService
}

// NewParetoIndexHandler 构造 handler。
func NewParetoIndexHandler(svc *service.ParetoIndexService) *ParetoIndexHandler {
	return &ParetoIndexHandler{svc: svc}
}

// Get 返回快照。
func (h *ParetoIndexHandler) Get(c *gin.Context) {
	if h == nil || h.svc == nil {
		response.Success(c, nil)
		return
	}
	snapshot, err := h.svc.Load(c.Request.Context())
	if err != nil {
		response.InternalError(c, "PARETO_INDEX_LOAD_FAILED: "+err.Error())
		return
	}
	response.Success(c, snapshot)
}
