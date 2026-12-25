package handler

import (
	"strconv"
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/service"
	middleware2 "github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/gin-gonic/gin"
)

// History 返回指纹检测历史（所有登录用户都能看，包含是谁跑的）。
func (h *ModelDoctorHandler) History(c *gin.Context) {
	if h == nil || h.fp == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	limit := 50
	if raw := strings.TrimSpace(c.Query("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil {
			limit = parsed
		}
	}
	runs, err := h.fp.History(c.Request.Context(), strings.TrimSpace(c.Query("model")), limit)
	if err != nil {
		response.InternalError(c, "MODEL_DOCTOR_HISTORY_FAILED: "+err.Error())
		return
	}
	response.Success(c, runs)
}

// ListTasks 返回全部定时任务（仅管理员）。
func (h *ModelDoctorHandler) ListTasks(c *gin.Context) {
	if h == nil || h.fp == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	tasks, err := h.fp.Tasks(c.Request.Context())
	if err != nil {
		response.InternalError(c, "MODEL_DOCTOR_TASKS_FAILED: "+err.Error())
		return
	}
	response.Success(c, tasks)
}

type modelDoctorTaskInput struct {
	Name          string `json:"name"`
	Model         string `json:"model"`
	IntervalHours int    `json:"interval_hours"`
	APIKeyID      int64  `json:"api_key_id"`
	Enabled       *bool  `json:"enabled"`
}

// CreateTask 新建定时任务（仅管理员）。
func (h *ModelDoctorHandler) CreateTask(c *gin.Context) {
	if h == nil || h.fp == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	subject, ok := middleware2.GetAuthSubjectFromContext(c)
	if !ok {
		response.Unauthorized(c, "未登录")
		return
	}
	var input modelDoctorTaskInput
	if err := c.ShouldBindJSON(&input); err != nil {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 请求体不是合法的 JSON")
		return
	}
	task := &service.ModelFingerprintTask{
		Name:          strings.TrimSpace(input.Name),
		Model:         strings.TrimSpace(input.Model),
		IntervalHours: input.IntervalHours,
		APIKeyID:      input.APIKeyID,
		OwnerUserID:   subject.UserID,
		Enabled:       true,
	}
	if input.Enabled != nil {
		task.Enabled = *input.Enabled
	}
	if err := h.fp.CreateTask(c.Request.Context(), task); err != nil {
		response.BadRequest(c, "MODEL_DOCTOR_TASK_INVALID: "+err.Error())
		return
	}
	response.Success(c, task)
}

// UpdateTask 更新定时任务（仅管理员）。
func (h *ModelDoctorHandler) UpdateTask(c *gin.Context) {
	if h == nil || h.fp == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 任务 ID 不合法")
		return
	}
	tasks, listErr := h.fp.Tasks(c.Request.Context())
	if listErr != nil {
		response.InternalError(c, "MODEL_DOCTOR_TASKS_FAILED: "+listErr.Error())
		return
	}
	var current *service.ModelFingerprintTask
	for i := range tasks {
		if tasks[i].ID == id {
			current = &tasks[i]
			break
		}
	}
	if current == nil {
		response.NotFound(c, "任务不存在")
		return
	}
	var input modelDoctorTaskInput
	if bindErr := c.ShouldBindJSON(&input); bindErr != nil {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 请求体不是合法的 JSON")
		return
	}
	if name := strings.TrimSpace(input.Name); name != "" {
		current.Name = name
	}
	if model := strings.TrimSpace(input.Model); model != "" {
		current.Model = model
	}
	if input.IntervalHours > 0 {
		current.IntervalHours = input.IntervalHours
	}
	if input.APIKeyID > 0 {
		current.APIKeyID = input.APIKeyID
	}
	if input.Enabled != nil {
		current.Enabled = *input.Enabled
	}
	if err := h.fp.UpdateTask(c.Request.Context(), current); err != nil {
		response.InternalError(c, "MODEL_DOCTOR_TASK_UPDATE_FAILED: "+err.Error())
		return
	}
	response.Success(c, current)
}

// DeleteTask 删除定时任务（仅管理员）。
func (h *ModelDoctorHandler) DeleteTask(c *gin.Context) {
	if h == nil || h.fp == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 任务 ID 不合法")
		return
	}
	if delErr := h.fp.DeleteTask(c.Request.Context(), id); delErr != nil {
		response.InternalError(c, "MODEL_DOCTOR_TASK_DELETE_FAILED: "+delErr.Error())
		return
	}
	response.Success(c, gin.H{"id": id})
}

// RunTask 立即执行一次任务（仅管理员）。
func (h *ModelDoctorHandler) RunTask(c *gin.Context) {
	if h == nil || h.fp == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 任务 ID 不合法")
		return
	}
	result, runErr := h.fp.RunTaskNow(c.Request.Context(), id)
	if runErr != nil {
		response.BadRequest(c, "MODEL_DOCTOR_TASK_RUN_FAILED: "+runErr.Error())
		return
	}
	response.Success(c, result)
}
