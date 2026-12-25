// Package modeldoctor 封装模型指纹与模型体检需要的本地数据。
//
// 指纹算法与参考库来自 dubias（MIT）：https://github.com/Ikaleio/dubias
// 参考库（unified_bank.json + shared_detector.bin）随二进制一起发布，
// 这样线上不依赖外网、也不会因为上游改数据而漂移。
package modeldoctor

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
)

//go:embed data/unified_bank.json data/shared_detector.bin data/enrollment-suite.json
var dataFS embed.FS

// Challenge 是一道指纹题。
type Challenge struct {
	ID            string
	ExpectedCount int
	Prompt        string
}

// Engine 持有已加载的参考库，可并发使用。
type Engine struct {
	detector *lmfpd.Detector
	suite    []Challenge
}

var (
	loadOnce sync.Once
	loaded   *Engine
	loadErr  error
)

// Load 加载（进程内只加载一次）参考库。首次调用会把内嵌的数据写到临时目录，
// SDK 以「本地目录」方式读取，全程不联网。
func Load(ctx context.Context) (*Engine, error) {
	loadOnce.Do(func() {
		loaded, loadErr = loadOnceInternal(ctx)
	})
	return loaded, loadErr
}

func loadOnceInternal(ctx context.Context) (*Engine, error) {
	dir, err := os.MkdirTemp("", "modeldoctor-*")
	if err != nil {
		return nil, err
	}
	for _, name := range []string{"unified_bank.json", "shared_detector.bin", "enrollment-suite.json"} {
		payload, readErr := dataFS.ReadFile("data/" + name)
		if readErr != nil {
			return nil, fmt.Errorf("读取内嵌数据 %s 失败: %w", name, readErr)
		}
		if writeErr := os.WriteFile(filepath.Join(dir, name), payload, 0o600); writeErr != nil {
			return nil, fmt.Errorf("写入临时数据 %s 失败: %w", name, writeErr)
		}
	}

	detector, err := lmfpd.Load(ctx, lmfpd.LoadOptions{Sources: []string{dir}})
	if err != nil {
		return nil, fmt.Errorf("加载指纹参考库失败: %w", err)
	}

	suitePayload, err := dataFS.ReadFile("data/enrollment-suite.json")
	if err != nil {
		return nil, err
	}
	var raw []struct {
		Condition     string `json:"condition"`
		Transport     string `json:"transport"`
		ChallengeID   string `json:"challenge_id"`
		ExpectedCount int    `json:"expected_count"`
		Prompt        string `json:"prompt"`
	}
	if err := json.Unmarshal(suitePayload, &raw); err != nil {
		return nil, fmt.Errorf("解析指纹题库失败: %w", err)
	}

	// 只取「干净传输」的题：不带 system、不走怪异的 transport，避免干扰指纹。
	suite := make([]Challenge, 0, 3)
	seen := map[string]bool{}
	for _, item := range raw {
		if item.Transport != "clean" || item.Prompt == "" || seen[item.ChallengeID] {
			continue
		}
		seen[item.ChallengeID] = true
		suite = append(suite, Challenge{ID: item.ChallengeID, ExpectedCount: item.ExpectedCount, Prompt: item.Prompt})
		if len(suite) == 3 {
			break
		}
	}
	if len(suite) == 0 {
		return nil, fmt.Errorf("指纹题库为空")
	}

	return &Engine{detector: detector, suite: suite}, nil
}

// BuiltAt 返回参考库的构建时间，页面上用来说明「库是哪一版」。
func (e *Engine) BuiltAt() string {
	if e == nil || e.detector == nil {
		return ""
	}
	return e.detector.BuiltAt()
}

// Challenges 返回用于一轮检测的题目。
func (e *Engine) Challenges() []Challenge {
	if e == nil {
		return nil
	}
	out := make([]Challenge, len(e.suite))
	copy(out, e.suite)
	return out
}

// Output 是模型对某道题的回答。
type Output struct {
	Text          string
	ExpectedCount int
}

// Analyze 用参考库给回答打分。
func (e *Engine) Analyze(outputs []Output) (*lmfpd.Analysis, error) {
	if e == nil || e.detector == nil {
		return nil, fmt.Errorf("指纹参考库未加载")
	}
	items := make([]lmfpd.Output, 0, len(outputs))
	for _, item := range outputs {
		items = append(items, lmfpd.Output{Text: item.Text, ExpectedCount: item.ExpectedCount})
	}
	return e.detector.Analyze(items, false)
}

// ParseNumbers 把回答里的数字序列解析出来（用于前端展示「识别到 N 个数字」）。
func ParseNumbers(text string) []int {
	return lmfpd.ParseNumbers(text)
}

// Preload 在后台预热参考库，避免第一个用户等好几秒。
func Preload() {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		_, _ = Load(ctx)
	}()
}
