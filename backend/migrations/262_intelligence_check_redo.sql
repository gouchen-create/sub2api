-- 智力检测「重做（换渠道复检）」（2026-12-22 主人要求）。
--
-- 场景：管理员看到某次跑测的作品不满意，点「重做」→ 弹框里给出 3~5 条理由
-- （这份理由同时就是去 A6 提交拉黑时要填的内容）→ 换一条渠道重新生成。
--
-- 三列各自的作用：
--   parent_run_id —— 这次是「从哪一次跑测重做来的」。用自引用而不是新表：
--                    一个 run 只可能有一个来源，链式重做顺着这一列就能回溯。
--   redo_reason   —— 重做时填的那份理由原文。必须落库：它是拉黑/追责的证据，
--                    只留在前端弹框里等于没有。默认空串 = 不是重做出来的稿子。
--   redo_round    —— 第几轮重做（首轮出稿 0，第一次重做 1 …）。前端用它决定
--                    要不要在作品右上角挂「复检版」那个低调标记。
--
-- 索引只为主索引服务：按 parent_run_id 反查「这一次被重做过几次」，
-- 数据量很小（跑测一天几十条），但反查会出现在列表页里，值得有索引。

ALTER TABLE intelligence_check_runs
    ADD COLUMN IF NOT EXISTS parent_run_id BIGINT,
    ADD COLUMN IF NOT EXISTS redo_reason TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS redo_round INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_intelligence_check_runs_parent_run_id
    ON intelligence_check_runs (parent_run_id);
