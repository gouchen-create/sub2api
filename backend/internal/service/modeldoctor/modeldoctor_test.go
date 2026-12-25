package modeldoctor

import (
	"context"
	"strings"
	"testing"
	"time"
)

// 这条用例会真的把内嵌的参考库写盘并加载一遍，验证「资源确实打进了二进制」
// 以及题库解析正常。加载一次约 1-3 秒，超时给 90 秒。
func TestLoadEngineFromEmbeddedData(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	engine, err := Load(ctx)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if engine.BuiltAt() == "" {
		t.Fatal("参考库 built_at 为空")
	}
	challenges := engine.Challenges()
	if len(challenges) != 3 {
		t.Fatalf("题库数量 = %d, want 3", len(challenges))
	}
	for _, challenge := range challenges {
		if challenge.Prompt == "" || challenge.ExpectedCount <= 0 {
			t.Fatalf("题目不完整: %+v", challenge)
		}
	}
}

func TestAnalyzeScoresAValidReply(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	engine, err := Load(ctx)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	challenge := engine.Challenges()[0]

	// 造一个「像样」的回答：expected_count 个 1..355 的整数
	var builder strings.Builder
	for i := 0; i < challenge.ExpectedCount; i++ {
		if i > 0 {
			builder.WriteString(", ")
		}
		builder.WriteString(itoaTest(1 + (i*37)%355))
	}
	analysis, err := engine.Analyze([]Output{{Text: builder.String(), ExpectedCount: challenge.ExpectedCount}})
	if err != nil {
		t.Fatalf("Analyze: %v", err)
	}
	if analysis == nil {
		t.Fatal("analysis 为空")
	}
	if strings.TrimSpace(analysis.Decision) == "" {
		t.Fatal("decision 为空")
	}
}

func TestParseNumbersKeepsOnlyInRange(t *testing.T) {
	numbers := ParseNumbers("1, 2, 400, 355, 0")
	for _, value := range numbers {
		if value < 1 || value > 355 {
			t.Fatalf("解析出越界数字 %d", value)
		}
	}
}

func itoaTest(value int) string {
	if value == 0 {
		return "0"
	}
	digits := ""
	for value > 0 {
		digits = string(rune('0'+value%10)) + digits
		value /= 10
	}
	return digits
}
