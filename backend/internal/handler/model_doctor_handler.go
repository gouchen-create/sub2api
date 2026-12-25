package handler

import (
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/service"
	middleware2 "github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/gin-gonic/gin"
)

// ModelDoctorHandler 暴露「模型体检」的两个能力：指纹检测与基础体检。
//
// 两者都用调用者自己提交的 sk- 密钥、打到我们自己的网关，
// 因此费用照常从该用户余额扣除，不需要额外计费逻辑。
type ModelDoctorHandler struct {
	svc   *service.ModelDoctorService
	fp    *service.ModelFingerprintService
	users *service.UserService
}

// NewModelDoctorHandler 构造 handler。
func NewModelDoctorHandler(svc *service.ModelDoctorService, fp *service.ModelFingerprintService, users *service.UserService) *ModelDoctorHandler {
	return &ModelDoctorHandler{svc: svc, fp: fp, users: users}
}

// SetFingerprintService 供 wire 在服务构造顺序受限时补注入。
func (h *ModelDoctorHandler) SetFingerprintService(fp *service.ModelFingerprintService) {
	h.fp = fp
}

type modelDoctorInput struct {
	Model    string `json:"model"`
	APIKey   string `json:"api_key"`
	APIKeyID int64  `json:"api_key_id"`
}

// Info 返回参考库版本等静态信息。
func (h *ModelDoctorHandler) Info(c *gin.Context) {
	if h == nil || h.svc == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	response.Success(c, gin.H{"bank_built_at": h.svc.BankBuiltAt(c.Request.Context())})
}

// Fingerprint 跑一轮指纹检测。
func (h *ModelDoctorHandler) Fingerprint(c *gin.Context) {
	if h == nil || h.svc == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	input, ok := bindModelDoctorInput(c)
	if !ok {
		return
	}
	subject, _ := middleware2.GetAuthSubjectFromContext(c)
	username := ""
	if h.users != nil && subject.UserID > 0 {
		if user, userErr := h.users.GetByID(c.Request.Context(), subject.UserID); userErr == nil && user != nil {
			username = user.Username
		}
	}

	var apiKeyID *int64
	if input.APIKeyID > 0 {
		value := input.APIKeyID
		apiKeyID = &value
	}

	// 有历史服务时走「跑一次 + 落库」，没有则退化为纯检测
	if h.fp != nil {
		result, err := h.fp.RunAndRecord(c.Request.Context(), subject.UserID, username, apiKeyID, input.APIKey, input.Model, gatewayBaseURL(c), nil)
		if err != nil {
			response.BadRequest(c, "MODEL_DOCTOR_FINGERPRINT_FAILED: "+err.Error())
			return
		}
		response.Success(c, result)
		return
	}

	result, err := h.svc.Fingerprint(c.Request.Context(), service.ModelDoctorFingerprintRequest{
		BaseURL: gatewayBaseURL(c),
		APIKey:  input.APIKey,
		Model:   input.Model,
	})
	if err != nil {
		response.BadRequest(c, "MODEL_DOCTOR_FINGERPRINT_FAILED: "+err.Error())
		return
	}
	response.Success(c, result)
}

// Basic 跑一轮基础体检。
func (h *ModelDoctorHandler) Basic(c *gin.Context) {
	if h == nil || h.svc == nil {
		response.InternalError(c, "MODEL_DOCTOR_INTERNAL: 服务未装配")
		return
	}
	input, ok := bindModelDoctorInput(c)
	if !ok {
		return
	}
	result, err := h.svc.BasicCheck(c.Request.Context(), service.ModelDoctorFingerprintRequest{
		BaseURL: gatewayBaseURL(c),
		APIKey:  input.APIKey,
		Model:   input.Model,
	})
	if err != nil {
		response.BadRequest(c, "MODEL_DOCTOR_BASIC_FAILED: "+err.Error())
		return
	}
	response.Success(c, result)
}

func bindModelDoctorInput(c *gin.Context) (modelDoctorInput, bool) {
	var input modelDoctorInput
	if err := c.ShouldBindJSON(&input); err != nil {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 请求体不是合法的 JSON")
		return input, false
	}
	input.Model = strings.TrimSpace(input.Model)
	input.APIKey = strings.TrimSpace(input.APIKey)
	if input.Model == "" {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 缺少 model")
		return input, false
	}
	if input.APIKey == "" {
		response.BadRequest(c, "MODEL_DOCTOR_BAD_REQUEST: 缺少 api_key")
		return input, false
	}
	return input, true
}

// gatewayBaseURL 从当前请求推导出访问网关用的 base URL（兼容反向代理）。
func gatewayBaseURL(c *gin.Context) string {
	scheme := "http"
	if c.Request.TLS != nil {
		scheme = "https"
	}
	if forwarded := c.GetHeader("X-Forwarded-Proto"); forwarded != "" {
		scheme = strings.TrimSpace(strings.Split(forwarded, ",")[0])
	}
	host := c.Request.Host
	if forwarded := c.GetHeader("X-Forwarded-Host"); forwarded != "" {
		host = strings.TrimSpace(strings.Split(forwarded, ",")[0])
	}
	return scheme + "://" + host
}
