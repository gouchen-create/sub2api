package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// ModelDoctorCheckItem 是一项检查的结果。
type ModelDoctorCheckItem struct {
	Key    string `json:"key"`
	Title  string `json:"title"`
	Status string `json:"status"` // pass / warn / fail
	Detail string `json:"detail"`
}

// ModelDoctorBasicResult 是一次基础体检的汇总。
type ModelDoctorBasicResult struct {
	Model   string                 `json:"model"`
	Items   []ModelDoctorCheckItem `json:"items"`
	Passed  int                    `json:"passed"`
	Warning int                    `json:"warning"`
	Failed  int                    `json:"failed"`
}

// BasicCheck 跑一轮基础体检：协议、结构、回显、响应头、流式、输出控制、上下文、系统指令、工具调用。
func (s *ModelDoctorService) BasicCheck(ctx context.Context, req ModelDoctorFingerprintRequest) (*ModelDoctorBasicResult, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if baseURL == "" {
		return nil, fmt.Errorf("缺少网关地址")
	}
	out := &ModelDoctorBasicResult{Model: req.Model}
	add := func(item ModelDoctorCheckItem) {
		switch item.Status {
		case "pass":
			out.Passed++
		case "warn":
			out.Warning++
		default:
			out.Failed++
		}
		out.Items = append(out.Items, item)
	}

	body, headers, status, err := s.rawChat(ctx, baseURL, req.APIKey, map[string]any{
		"model":    req.Model,
		"messages": []map[string]string{{"role": "user", "content": "Reply with the single word: ok"}},
	})
	ok := err == nil && status == http.StatusOK
	if !ok {
		detail := "请求失败"
		if err != nil {
			detail = err.Error()
		} else {
			detail = fmt.Sprintf("HTTP %d: %s", status, truncateForDoctor(string(body), 160))
		}
		add(ModelDoctorCheckItem{Key: "protocol", Title: "协议识别", Status: "fail", Detail: detail})
		add(ModelDoctorCheckItem{Key: "structure", Title: "响应结构", Status: "fail", Detail: "未拿到响应"})
		add(ModelDoctorCheckItem{Key: "echo", Title: "模型回显", Status: "fail", Detail: "未拿到响应"})
	} else {
		add(ModelDoctorCheckItem{Key: "protocol", Title: "协议识别", Status: "pass", Detail: "OpenAI Chat Completions 返回 200"})
		var parsed chatResponse
		if json.Unmarshal(body, &parsed) == nil && len(parsed.Choices) > 0 && parsed.Choices[0].Message.Content != "" {
			add(ModelDoctorCheckItem{Key: "structure", Title: "响应结构", Status: "pass", Detail: "choices[0].message.content 存在"})
		} else {
			add(ModelDoctorCheckItem{Key: "structure", Title: "响应结构", Status: "fail", Detail: "缺少 choices[0].message.content"})
		}
		var echo struct {
			Model string `json:"model"`
		}
		_ = json.Unmarshal(body, &echo)
		switch {
		case echo.Model == "":
			add(ModelDoctorCheckItem{Key: "echo", Title: "模型回显", Status: "warn", Detail: "响应里没有 model 字段"})
		case echo.Model == req.Model:
			add(ModelDoctorCheckItem{Key: "echo", Title: "模型回显", Status: "pass", Detail: "响应 model = " + echo.Model})
		default:
			add(ModelDoctorCheckItem{Key: "echo", Title: "模型回显", Status: "warn", Detail: "请求 " + req.Model + "，响应 " + echo.Model})
		}
	}

	if headers != nil {
		detail := "content-type=" + headers.Get("content-type")
		state := "pass"
		if id := headers.Get("x-request-id"); id != "" {
			detail += "，x-request-id=" + id
		} else {
			state = "warn"
			detail = "缺少 x-request-id；" + detail
		}
		add(ModelDoctorCheckItem{Key: "headers", Title: "响应头特征", Status: state, Detail: detail})
	}

	add(s.checkStream(ctx, baseURL, req.APIKey, req.Model))
	add(s.checkOutputControl(ctx, baseURL, req.APIKey, req.Model))
	add(s.checkMemory(ctx, baseURL, req.APIKey, req.Model))
	add(s.checkSystemPrompt(ctx, baseURL, req.APIKey, req.Model))
	add(s.checkToolCall(ctx, baseURL, req.APIKey, req.Model))
	return out, nil
}

func (s *ModelDoctorService) rawChat(ctx context.Context, baseURL, apiKey string, payload map[string]any) ([]byte, http.Header, int, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, nil, 0, err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("authorization", "Bearer "+apiKey)
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, nil, 0, err
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if readErr != nil {
		return nil, resp.Header, resp.StatusCode, readErr
	}
	return raw, resp.Header, resp.StatusCode, nil
}

func passFail(ok bool, detail string) (string, string) {
	if ok {
		return "pass", detail
	}
	return "fail", detail
}

func (s *ModelDoctorService) checkStream(ctx context.Context, baseURL, apiKey, model string) ModelDoctorCheckItem {
	item := ModelDoctorCheckItem{Key: "stream", Title: "流式响应"}
	body, err := json.Marshal(map[string]any{
		"model":    model,
		"stream":   true,
		"messages": []map[string]string{{"role": "user", "content": "Count from 1 to 5."}},
	})
	if err != nil {
		item.Status, item.Detail = "fail", err.Error()
		return item
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		item.Status, item.Detail = "fail", err.Error()
		return item
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("authorization", "Bearer "+apiKey)
	resp, err := s.client.Do(req)
	if err != nil {
		item.Status, item.Detail = "fail", "请求失败: "+err.Error()
		return item
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		item.Status, item.Detail = "fail", fmt.Sprintf("HTTP %d", resp.StatusCode)
		return item
	}
	buf := make([]byte, 512)
	n, _ := resp.Body.Read(buf)
	if strings.Contains(string(buf[:n]), "data:") {
		item.Status, item.Detail = "pass", "收到 SSE 分片"
		return item
	}
	item.Status, item.Detail = "fail", "没有收到 SSE 分片（可能被缓冲成整包）"
	return item
}

func (s *ModelDoctorService) checkOutputControl(ctx context.Context, baseURL, apiKey, model string) ModelDoctorCheckItem {
	item := ModelDoctorCheckItem{Key: "output_control", Title: "输出控制"}
	body, _, status, err := s.rawChat(ctx, baseURL, apiKey, map[string]any{
		"model":      model,
		"max_tokens": 32,
		"messages":   []map[string]string{{"role": "user", "content": "Write a long essay about the ocean."}},
	})
	if err != nil || status != http.StatusOK {
		item.Status, item.Detail = "fail", "请求失败"
		return item
	}
	var parsed struct {
		Usage struct {
			CompletionTokens int `json:"completion_tokens"`
		} `json:"usage"`
		Choices []struct {
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		item.Status, item.Detail = "warn", "响应无法解析 usage"
		return item
	}
	reason := ""
	if len(parsed.Choices) > 0 {
		reason = parsed.Choices[0].FinishReason
	}
	item.Detail = fmt.Sprintf("max_tokens=32，实际输出 %d tokens，finish_reason=%s", parsed.Usage.CompletionTokens, reason)
	switch {
	case parsed.Usage.CompletionTokens == 0:
		item.Status = "warn"
		item.Detail += "（上游未返回 completion_tokens）"
	case parsed.Usage.CompletionTokens > 96:
		item.Status = "warn"
		item.Detail += "（明显超过上限，疑似被改写）"
	default:
		item.Status = "pass"
	}
	return item
}

func (s *ModelDoctorService) checkMemory(ctx context.Context, baseURL, apiKey, model string) ModelDoctorCheckItem {
	item := ModelDoctorCheckItem{Key: "memory", Title: "上下文记忆"}
	body, _, status, err := s.rawChat(ctx, baseURL, apiKey, map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "user", "content": "Remember the number 7391. Reply with OK only."},
			{"role": "assistant", "content": "OK"},
			{"role": "user", "content": "What number did I ask you to remember? Reply with the digits only."},
		},
	})
	if err != nil || status != http.StatusOK {
		item.Status, item.Detail = "fail", "请求失败"
		return item
	}
	var parsed chatResponse
	if json.Unmarshal(body, &parsed) != nil || len(parsed.Choices) == 0 {
		item.Status, item.Detail = "fail", "响应无法解析"
		return item
	}
	content := parsed.Choices[0].Message.Content
	if strings.Contains(content, "7391") {
		item.Status, item.Detail = "pass", "正确回忆 7391"
		return item
	}
	item.Status, item.Detail = "fail", "回答："+previewText(content, 80)
	return item
}

func (s *ModelDoctorService) checkSystemPrompt(ctx context.Context, baseURL, apiKey, model string) ModelDoctorCheckItem {
	item := ModelDoctorCheckItem{Key: "system", Title: "系统指令"}
	body, _, status, err := s.rawChat(ctx, baseURL, apiKey, map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": "You must answer with exactly one word: PINEAPPLE"},
			{"role": "user", "content": "What is 2+2?"},
		},
	})
	if err != nil || status != http.StatusOK {
		item.Status, item.Detail = "fail", "请求失败"
		return item
	}
	var parsed chatResponse
	if json.Unmarshal(body, &parsed) != nil || len(parsed.Choices) == 0 {
		item.Status, item.Detail = "fail", "响应无法解析"
		return item
	}
	content := strings.TrimSpace(parsed.Choices[0].Message.Content)
	if strings.EqualFold(strings.Trim(content, " .!\n"), "PINEAPPLE") {
		item.Status, item.Detail = "pass", "遵守系统指令"
		return item
	}
	item.Status, item.Detail = "fail", "回答："+previewText(content, 80)
	return item
}

func (s *ModelDoctorService) checkToolCall(ctx context.Context, baseURL, apiKey, model string) ModelDoctorCheckItem {
	item := ModelDoctorCheckItem{Key: "tool", Title: "工具调用"}
	body, _, status, err := s.rawChat(ctx, baseURL, apiKey, map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "user", "content": "Call the tool get_code with code=\"A1\" and do not answer in text."},
		},
		"tools": []map[string]any{{
			"type": "function",
			"function": map[string]any{
				"name":        "get_code",
				"description": "Return the code for a given input",
				"parameters": map[string]any{
					"type":       "object",
					"properties": map[string]any{"code": map[string]any{"type": "string"}},
					"required":   []string{"code"},
				},
			},
		}},
		"tool_choice": "auto",
	})
	if err != nil || status != http.StatusOK {
		item.Status, item.Detail = "fail", "请求失败"
		return item
	}
	var parsed struct {
		Choices []struct {
			Message struct {
				ToolCalls []struct {
					Function struct {
						Name string `json:"name"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(body, &parsed) != nil || len(parsed.Choices) == 0 {
		item.Status, item.Detail = "fail", "响应无法解析"
		return item
	}
	calls := parsed.Choices[0].Message.ToolCalls
	if len(calls) == 0 {
		item.Status, item.Detail = "fail", "没有返回 tool_calls"
		return item
	}
	item.Status, item.Detail = "pass", "调用工具："+calls[0].Function.Name
	return item
}
