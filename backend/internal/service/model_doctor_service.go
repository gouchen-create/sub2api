package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/service/modeldoctor"
)

// 模型体检：指纹检测（dubias 算法 + 参考库）与「这个接口到底是不是它声称的模型」的核验。
//
// 所有请求都打到**我们自己网关**的 /v1/chat/completions，用调用者自己的 API Key，
// 因此费用照常从该用户余额里扣，不需要第二套计费。

// ModelDoctorFingerprintRequest 是一次指纹检测的入参。
type ModelDoctorFingerprintRequest struct {
	// BaseURL 是我们自己的网关地址（由 handler 从请求里推导，例如 https://chenshuapi.com）。
	BaseURL string
	// APIKey 是调用者自己的 sk- 密钥。
	APIKey string
	// Model 是要检测的模型 ID。
	Model string
}

// ModelDoctorFingerprintSample 是单道题的执行情况。
type ModelDoctorFingerprintSample struct {
	ChallengeID   string `json:"challenge_id"`
	ExpectedCount int    `json:"expected_count"`
	Numbers       int    `json:"numbers"`
	Accepted      bool   `json:"accepted"`
	LatencyMs     int    `json:"latency_ms"`
	TotalTokens   int    `json:"total_tokens"`
	Error         string `json:"error"`
	Preview       string `json:"preview"`
}

// ModelDoctorCandidate 是参考库里的一个候选模型。
type ModelDoctorCandidate struct {
	Model       string   `json:"model"`
	DisplayName string   `json:"display_name"`
	Family      string   `json:"family"`
	FamilyName  string   `json:"family_name"`
	Score       float64  `json:"score"`
	Probability *float64 `json:"probability"`
}

// ModelDoctorFingerprintResult 是一次指纹检测的结论。
type ModelDoctorFingerprintResult struct {
	Decision             string                     `json:"decision"`
	Prediction           string                     `json:"prediction"`
	PredictionName       string                     `json:"prediction_name"`
	FamilyPrediction     string                     `json:"family_prediction"`
	FamilyPredictionName string                     `json:"family_prediction_name"`
	Probability          *float64                   `json:"probability"`
	ProbabilityStatus    string                     `json:"probability_status"`
	BankBuiltAt          string                     `json:"bank_built_at"`
	Samples              []ModelDoctorFingerprintSample `json:"samples"`
	Candidates           []ModelDoctorCandidate     `json:"candidates"`
}

// ModelDoctorService 负责跑指纹检测与基础体检。
type ModelDoctorService struct {
	client *http.Client
}

// NewModelDoctorService 构造服务。
func NewModelDoctorService() *ModelDoctorService {
	return &ModelDoctorService{
		client: &http.Client{Timeout: 180 * time.Second},
	}
}

// BankBuiltAt 返回参考库版本（加载失败时返回空串）。
func (s *ModelDoctorService) BankBuiltAt(ctx context.Context) string {
	engine, err := modeldoctor.Load(ctx)
	if err != nil {
		return ""
	}
	return engine.BuiltAt()
}

// Fingerprint 跑一轮指纹检测：发 3 道题 → 收回答 → 用参考库打分。
func (s *ModelDoctorService) Fingerprint(ctx context.Context, req ModelDoctorFingerprintRequest) (*ModelDoctorFingerprintResult, error) {
	engine, err := modeldoctor.Load(ctx)
	if err != nil {
		return nil, err
	}

	challenges := engine.Challenges()
	if len(challenges) == 0 {
		return nil, fmt.Errorf("指纹题库为空")
	}

	baseURL := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if baseURL == "" {
		return nil, fmt.Errorf("缺少网关地址")
	}

	outputs := make([]modeldoctor.Output, 0, len(challenges))
	samples := make([]ModelDoctorFingerprintSample, 0, len(challenges))
	for _, challenge := range challenges {
		sample := ModelDoctorFingerprintSample{
			ChallengeID:   challenge.ID,
			ExpectedCount: challenge.ExpectedCount,
		}
		started := time.Now()
		text, tokens, callErr := s.chat(ctx, baseURL, req.APIKey, req.Model, challenge.Prompt)
		sample.LatencyMs = int(time.Since(started).Milliseconds())
		sample.TotalTokens = tokens
		if callErr != nil {
			sample.Error = callErr.Error()
			samples = append(samples, sample)
			continue
		}
		numbers := modeldoctor.ParseNumbers(text)
		sample.Numbers = len(numbers)
		sample.Preview = previewText(text, 160)
		outputs = append(outputs, modeldoctor.Output{Text: text, ExpectedCount: challenge.ExpectedCount})
		samples = append(samples, sample)
	}

	if len(outputs) == 0 {
		return nil, fmt.Errorf("三道题全部失败，最后一个错误：%s", lastError(samples))
	}

	analysis, err := engine.Analyze(outputs)
	if err != nil {
		return nil, err
	}

	// 把实际解析到的数字数量回填到样本上（Analyze 内部会做同样的解析）
	result := &ModelDoctorFingerprintResult{
		Decision:             analysis.Decision,
		Prediction:           analysis.Prediction,
		PredictionName:       analysis.PredictionName,
		FamilyPrediction:     analysis.FamilyPrediction,
		FamilyPredictionName: analysis.FamilyPredictionName,
		Probability:          analysis.Probability,
		ProbabilityStatus:    analysis.ProbabilityStatus,
		BankBuiltAt:          engine.BuiltAt(),
		Samples:              samples,
	}
	limit := 5
	if len(analysis.Results) < limit {
		limit = len(analysis.Results)
	}
	for _, item := range analysis.Results[:limit] {
		result.Candidates = append(result.Candidates, ModelDoctorCandidate{
			Model:       item.Model,
			DisplayName: item.DisplayName,
			Family:      item.Family,
			FamilyName:  item.FamilyName,
			Score:       item.Score,
			Probability: item.Probability,
		})
	}
	return result, nil
}

type chatRequest struct {
	Model    string        `json:"model"`
	Messages []chatMessage `json:"messages"`
	Stream   bool          `json:"stream"`
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Usage struct {
		TotalTokens int `json:"total_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// chat 调我们自己的 /v1/chat/completions，用调用者的 Key。
func (s *ModelDoctorService) chat(ctx context.Context, baseURL, apiKey, model, prompt string) (string, int, error) {
	payload, err := json.Marshal(chatRequest{
		Model:    model,
		Messages: []chatMessage{{Role: "user", Content: prompt}},
		Stream:   false,
	})
	if err != nil {
		return "", 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/v1/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return "", 0, err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("authorization", "Bearer "+apiKey)

	resp, err := s.client.Do(req)
	if err != nil {
		return "", 0, fmt.Errorf("请求网关失败: %w", err)
	}
	defer resp.Body.Close()
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if readErr != nil {
		return "", 0, readErr
	}
	if resp.StatusCode != http.StatusOK {
		return "", 0, fmt.Errorf("网关返回 %d: %s", resp.StatusCode, truncateForDoctor(string(body), 200))
	}
	var parsed chatResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", 0, fmt.Errorf("响应不是合法 JSON: %w", err)
	}
	if parsed.Error != nil && parsed.Error.Message != "" {
		return "", 0, fmt.Errorf("网关报错: %s", parsed.Error.Message)
	}
	if len(parsed.Choices) == 0 {
		return "", 0, fmt.Errorf("响应里没有 choices")
	}
	text := parsed.Choices[0].Message.Content
	if strings.TrimSpace(text) == "" {
		return "", parsed.Usage.TotalTokens, fmt.Errorf("模型返回空内容")
	}
	return text, parsed.Usage.TotalTokens, nil
}

func previewText(text string, limit int) string {
	cleaned := strings.TrimSpace(strings.ReplaceAll(text, "\n", " "))
	if len(cleaned) <= limit {
		return cleaned
	}
	return cleaned[:limit] + "…"
}

func truncateForDoctor(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return value[:limit] + "…"
}

func lastError(samples []ModelDoctorFingerprintSample) string {
	for i := len(samples) - 1; i >= 0; i-- {
		if samples[i].Error != "" {
			return samples[i].Error
		}
	}
	return "未知错误"
}
