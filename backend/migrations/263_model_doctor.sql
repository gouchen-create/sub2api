-- 模型体检：指纹检测历史 + 管理员定时任务
-- 历史对所有登录用户可见（页面展示"谁跑的"），任务只有管理员能管理。

CREATE TABLE IF NOT EXISTS model_fingerprint_runs (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT       NOT NULL,
    username        TEXT         NOT NULL DEFAULT '',
    api_key_id      BIGINT,
    task_id         BIGINT,
    model           TEXT         NOT NULL,
    decision        TEXT         NOT NULL DEFAULT '',
    prediction      TEXT         NOT NULL DEFAULT '',
    prediction_name TEXT         NOT NULL DEFAULT '',
    family          TEXT         NOT NULL DEFAULT '',
    family_name     TEXT         NOT NULL DEFAULT '',
    probability     DOUBLE PRECISION,
    bank_built_at   TEXT         NOT NULL DEFAULT '',
    total_tokens    INTEGER      NOT NULL DEFAULT 0,
    latency_ms      INTEGER      NOT NULL DEFAULT 0,
    candidates      JSONB        NOT NULL DEFAULT '[]'::jsonb,
    samples         JSONB        NOT NULL DEFAULT '[]'::jsonb,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_model_fingerprint_runs_created
    ON model_fingerprint_runs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_model_fingerprint_runs_model_created
    ON model_fingerprint_runs (model, created_at DESC);

CREATE TABLE IF NOT EXISTS model_fingerprint_tasks (
    id             BIGSERIAL PRIMARY KEY,
    name           TEXT         NOT NULL DEFAULT '',
    model          TEXT         NOT NULL,
    interval_hours INTEGER      NOT NULL DEFAULT 24,
    api_key_id     BIGINT       NOT NULL,
    owner_user_id  BIGINT       NOT NULL,
    enabled        BOOLEAN      NOT NULL DEFAULT TRUE,
    last_run_at    TIMESTAMPTZ,
    last_error     TEXT         NOT NULL DEFAULT '',
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_model_fingerprint_tasks_enabled
    ON model_fingerprint_tasks (enabled, last_run_at);
