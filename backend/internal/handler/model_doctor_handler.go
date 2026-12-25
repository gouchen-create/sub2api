package handler

import (
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

// ModelDoctorHandler 暴露「模型体检」的两个能力：指纹检测与基础体检。
//
// 两者都用调用者自己提交的 sk- 密钥、打到我们自己的网关，
// 因此费用照常从该用户余额扣除，不需要额外计费逻辑。
type ModelDoctorHandler struct {
	svc *service.ModelDoctorService
}

// NewModelDoctorHandler 构造 handler。
func NewModelDoctorHandler(svc *service.ModelDoctorService) *ModelDoctorHandler {
	return &ModelDoctorHandler{svc: svc}
}

type modelDoctorInput struct {
	Model  string `json:"model"`
	APIKey string `json:"api_key"`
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
