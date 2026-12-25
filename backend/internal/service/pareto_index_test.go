package service

import (
	"testing"
	"time"
)

func paretoFloatPtr(v float64) *float64 { return &v }

func aaItem(name, creator string, index, cost, in, out float64) paretoAAItem {
	var item paretoAAItem
	item.Name = name
	item.ModelCreator.Name = creator
	item.Evaluations.IntelligenceIndex = paretoFloatPtr(index)
	item.CostIndex.CostPerTask.TotalCost = paretoFloatPtr(cost)
	item.Pricing.Input = paretoFloatPtr(in)
	item.Pricing.Output = paretoFloatPtr(out)
	return item
}

func TestSplitParetoModelName(t *testing.T) {
	cases := []struct {
		name  string
		base  string
		level string
	}{
		{"GPT-6.3 Astra (High, Default Fallback)", "GPT-6.3 Astra", "high"},
		{"Claude Fable 5.2 (max)", "Claude Fable 5.2", "max"},
		{"DeepSeek V4.1 Flash (Non-reasoning)", "DeepSeek V4.1 Flash", "non-reasoning"},
		{"Plain Model", "Plain Model", "default"},
	}
	for _, c := range cases {
		base, level := splitParetoModelName(c.name)
		if base != c.base || level != c.level {
			t.Fatalf("%s -> (%q, %q), want (%q, %q)", c.name, base, level, c.base, c.level)
		}
	}
}

func TestBuildParetoSnapshotCollapsesLevels(t *testing.T) {
	items := []paretoAAItem{
		aaItem("GPT-6.3 Astra (low)", "OpenAI", 50, 1, 4, 8),
		aaItem("GPT-6.3 Astra (max)", "OpenAI", 64, 3, 10, 20),
		aaItem("Claude Fable 5.2 (max)", "Anthropic", 65, 2, 10, 20),
		aaItem("No Index Model (max)", "OpenAI", 0, 2, 10, 20),
	}
	snapshot, err := buildParetoSnapshot(items, 5, time.Date(2026, 12, 26, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("buildParetoSnapshot: %v", err)
	}
	if len(snapshot.Families) != 2 {
		t.Fatalf("families = %d, want 2", len(snapshot.Families))
	}
	// 按最高分排序：Claude 65 在前
	if snapshot.Families[0].ID != "claude-fable-5-2" {
		t.Fatalf("first family = %s, want claude-fable-5-2", snapshot.Families[0].ID)
	}
	var astra *ParetoIndexFamily
	for i := range snapshot.Families {
		if snapshot.Families[i].ID == "gpt-6-3-astra" {
			astra = &snapshot.Families[i]
		}
	}
	if astra == nil {
		t.Fatal("missing gpt-6-3-astra")
	}
	if len(astra.Levels) != 2 {
		t.Fatalf("astra levels = %d, want 2", len(astra.Levels))
	}
	// 等级按 non-reasoning → ... → max 排序
	if astra.Levels[0].Level != "low" || astra.Levels[1].Level != "max" {
		t.Fatalf("level order = %v", []string{astra.Levels[0].Level, astra.Levels[1].Level})
	}
	if astra.Levels[1].Index != 64 {
		t.Fatalf("max level index = %v, want 64", astra.Levels[1].Index)
	}
	if snapshot.IndexVersion != 5 {
		t.Fatalf("index version = %d, want 5", snapshot.IndexVersion)
	}
}

func TestBuildParetoSnapshotRejectsEmpty(t *testing.T) {
	_, err := buildParetoSnapshot([]paretoAAItem{aaItem("X (max)", "Y", 0, 1, 1, 1)}, 1, time.Now())
	if err == nil {
		t.Fatal("expected error when no usable rows")
	}
}
