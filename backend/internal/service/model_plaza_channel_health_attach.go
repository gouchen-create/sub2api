package service

import (
	"context"
	"sort"
	"strings"
)

// 这个文件负责把渠道健康「贴」到广场模型上：先查缓存快照，再按 (分组, 模型) 查表。
//
// 单独一个文件是为了让 model_plaza_service.go 的主流程只多一行调用，
// 出错也不影响定价展示。

// attachChannelHealth 给每个分组的每个模型填上渠道健康。
//
// 这里故意做成「尽力而为」：
//   - 拿不到数据源（没注入 / 单测场景）→ 什么都不填，接口里这个字段直接省略；
//   - 快照里没这个模型 → 填 unknown（State=unknown、成功率 nil），前端画灰色「—」；
//   - 任何一步都不会 panic：ChannelHealthSnapshot 永不返回 nil。
func (s *ModelPlazaService) attachChannelHealth(ctx context.Context, groups []PlazaGroup) {
	if s == nil || len(groups) == 0 {
		return
	}
	snapshot := s.ChannelHealthSnapshot(ctx)
	for gi := range groups {
		g := &groups[gi]
		for mi := range g.Models {
			health := snapshot.Lookup(g.ID, g.Models[mi].Name)
			g.Models[mi].ChannelHealth = &health
		}
	}
}

// plazaChannelHealthProbeTargets 从整理好的快照里挑出「需要取脉冲序列的 (监控, 模型)」。
//
// 为什么键要用快照的这条监控而不是只按模型名去查：快照里每个 (分组, 模型) 只有一条赢家
// （见 buildPlazaChannelHealthSnapshot 的择优规则），脉冲条必须画**赢家那条监控**的历史，
// 不然会出现「健康条写着 99% 绿、旁边脉冲全是红的」这种自相矛盾的画面。
//
// 一个模型只查一条监控的历史，所以本数就是「广场上带健康条的模型数」，不会随监控总数膨胀。
// 排序（monitor_id 升序，同监控内按模型名）是为了让发给数据库的参数每次顺序一致，
// 便于对照日志排查、也避免执行计划因为参数顺序抖动。
func plazaChannelHealthProbeTargets(items map[plazaChannelHealthKey]PlazaChannelHealth) []ModelPlazaChannelHealthProbeKey {
	targets := make([]ModelPlazaChannelHealthProbeKey, 0, len(items))
	for key, health := range items {
		if health.sourceMonitorID <= 0 {
			continue
		}
		targets = append(targets, ModelPlazaChannelHealthProbeKey{
			MonitorID: health.sourceMonitorID,
			Model:     key.Model,
		})
	}
	sort.Slice(targets, func(i, j int) bool {
		if targets[i].MonitorID != targets[j].MonitorID {
			return targets[i].MonitorID < targets[j].MonitorID
		}
		return targets[i].Model < targets[j].Model
	})
	return targets
}

// plazaChannelHealthProbeRateLimit 判定成功率用「最近多少次真实探测」。
//
// 2026-12-22 主人定死：「渠道健康的成功率以下面的条形块去判定，不要以 7 天内的去判定，
// 渠道健康的结论以最近 30 次试探为准」。30 这个数写在主人原话里，别自己改：
// 条带上最多画 60 根，取最近 30 根算成功率，既能盖住「刚刚开始坏」，又不会被一周前的旧账拖住。
const plazaChannelHealthProbeRateLimit = 30

// plazaChannelHealthRateFromProbes 用最近 N 次真实探测算成功率（0~100）。
//
// 口径与「7 天可用率」保持同一套：**operational 和 degraded 都算成功**，failed / error 算失败
// （见 repository/channel_monitor_model_probe_repo.go 里 AggregateModelHealth 的 FILTER 条件）。
// 为什么不让 degraded 算失败：degraded 是「慢但答出来了」，把它算成失败会让一条只是变慢的渠道
// 直接被判红，和用户实际体验不符；条带上的黄色已经把这个「慢」表达出来了。
//
// 认不出来的状态（后端以后新加的值 / 空串）：**算失败**。理由和条带那边不同 ——
// 条带画灰只是「这一根读不懂」，而成功率是要给用户看的结论，读不懂的结果不能计成成功。
// 返回 (rate, used)：used 是这次真正参与计算的探测条数（不足 30 次就按实际条数），
// 调用方用它回填 SampleCount，前端才能说清「这个百分比是几次里算出来的」。
func plazaChannelHealthRateFromProbes(probes []string) (*float64, int) {
	if len(probes) == 0 {
		return nil, 0
	}
	if len(probes) > plazaChannelHealthProbeRateLimit {
		probes = probes[len(probes)-plazaChannelHealthProbeRateLimit:]
	}
	ok := 0
	for _, status := range probes {
		switch strings.ToLower(strings.TrimSpace(status)) {
		case "operational", "degraded":
			ok++
		}
	}
	return plazaChannelHealthRate(int64(len(probes)), int64(ok)), len(probes)
}

// attachPlazaChannelHealthProbes 把查回来的探测序列贴到快照对应条目上，
// 并用「最近 30 次探测」重算成功率与档位。
//
// 四件必须守住的事：
//  1. **绝不把 probes 变回 nil**：查不到历史的条目不赋值，保持 build 阶段摆好的空切片，
//     这样 JSON 里永远是 []（前端用 length 判断，不用写 null 分支）。
//  2. 只认「监控自己那一条」：行上的 MonitorID 必须等于该键在快照里对应的监控 id，
//     对不上就跳过（防御 SQL 侧将来不小心漏了 model 分区）。
//  3. 原地改 map：PlazaChannelHealth 是值类型，改完直接写回 items，不用再建一张表。
//  4. **有探测序列就以它为准**：成功率、档位、样本数三样一起按最近 30 根重算，
//     不再用 7 天窗口那个数（主人 2026-12-22 要求）。没有序列的条目保持 7 天口径不动 ——
//     那种情况是「这条渠道根本没采到逐次历史」，不能凭空把结论清空。
func attachPlazaChannelHealthProbes(
	items map[plazaChannelHealthKey]PlazaChannelHealth,
	rows map[ModelPlazaChannelHealthProbeKey][]string,
) {
	if len(items) == 0 || len(rows) == 0 {
		return
	}
	for key := range items {
		health := items[key]
		if health.sourceMonitorID <= 0 {
			continue
		}
		// 空切片也要当成「有这一行的历史」吗？不。SQL 侧只返回真的查到了历史的分区，
		// 所以空切片理论上不会出现；但即便出现，赋空切片和不赋值效果一样，都输出 []。
		probes, ok := rows[ModelPlazaChannelHealthProbeKey{MonitorID: health.sourceMonitorID, Model: key.Model}]
		if !ok {
			continue
		}
		health.Probes = probes
		if rate, used := plazaChannelHealthRateFromProbes(probes); rate != nil {
			health.SuccessRate = rate
			health.State = plazaChannelHealthState(rate)
			health.SampleCount = used
		}
		items[key] = health
	}
}

// channelHealthEnabled 是「这个请求要不要贴健康条」的单一判定。
//
// 两个条件都满足才贴：① 后台开关 model_plaza_channel_health_enabled 为 true；
// ② 注入过数据源（没数据源贴不了，也别白占字段）。
// 两者任一不满足就返回 false，广场响应里干脆不带这个字段，前端的判断最简单：
// 「有 channel_health 就画，没有就不画」。
func (s *ModelPlazaService) channelHealthEnabled(ctx context.Context) bool {
	if s == nil {
		return false
	}
	s.channelHealthMu.RLock()
	hasSource := s.channelHealthSource != nil
	s.channelHealthMu.RUnlock()
	if !hasSource {
		return false
	}
	return s.ModelPlazaChannelHealthEnabled(ctx)
}
