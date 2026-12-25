package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// modelFingerprintRepository 用原生 SQL 存指纹检测历史与定时任务。
//
// 为什么不用 Ent：这两张表只在「模型体检」里读写，字段也很稳定（一次检测就是一行），
// 为它们生成一整套 Ent 模型（含 edge、builder、predicate）收益不大；
// 直接用 SQL 反而让「一次检测 = 一条记录」这个语义更清楚。
type modelFingerprintRepository struct {
	db *sql.DB
}

// NewModelFingerprintRepository 构造仓储。
func NewModelFingerprintRepository(db *sql.DB) service.ModelFingerprintRepository {
	return &modelFingerprintRepository{db: db}
}

func (r *modelFingerprintRepository) CreateRun(ctx context.Context, run *service.ModelFingerprintRun) error {
	candidates, err := json.Marshal(run.Candidates)
	if err != nil {
		return err
	}
	samples, err := json.Marshal(run.Samples)
	if err != nil {
		return err
	}
	return r.db.QueryRowContext(ctx, `
		INSERT INTO model_fingerprint_runs
			(user_id, username, api_key_id, task_id, model, decision, prediction, prediction_name,
			 family, family_name, probability, bank_built_at, total_tokens, latency_ms, candidates, samples)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
		RETURNING id, created_at`,
		run.UserID, run.Username, run.APIKeyID, run.TaskID, run.Model, run.Decision, run.Prediction, run.PredictionName,
		run.Family, run.FamilyName, run.Probability, run.BankBuiltAt, run.TotalTokens, run.LatencyMs, candidates, samples,
	).Scan(&run.ID, &run.CreatedAt)
}

func (r *modelFingerprintRepository) ListRuns(ctx context.Context, model string, limit int) ([]service.ModelFingerprintRun, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	query := `
		SELECT id, user_id, username, model, decision, prediction, prediction_name, family, family_name,
		       probability, bank_built_at, total_tokens, latency_ms, created_at
		FROM model_fingerprint_runs`
	args := []any{}
	if model != "" {
		query += " WHERE model = $1 ORDER BY created_at DESC LIMIT $2"
		args = append(args, model, limit)
	} else {
		query += " ORDER BY created_at DESC LIMIT $1"
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]service.ModelFingerprintRun, 0, limit)
	for rows.Next() {
		var item service.ModelFingerprintRun
		if err := rows.Scan(&item.ID, &item.UserID, &item.Username, &item.Model, &item.Decision, &item.Prediction,
			&item.PredictionName, &item.Family, &item.FamilyName, &item.Probability, &item.BankBuiltAt,
			&item.TotalTokens, &item.LatencyMs, &item.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (r *modelFingerprintRepository) ListTasks(ctx context.Context) ([]service.ModelFingerprintTask, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, name, model, interval_hours, api_key_id, owner_user_id, enabled, last_run_at, last_error,
		       created_at, updated_at
		FROM model_fingerprint_tasks ORDER BY id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []service.ModelFingerprintTask{}
	for rows.Next() {
		var task service.ModelFingerprintTask
		var lastRun sql.NullTime
		if err := rows.Scan(&task.ID, &task.Name, &task.Model, &task.IntervalHours, &task.APIKeyID,
			&task.OwnerUserID, &task.Enabled, &lastRun, &task.LastError, &task.CreatedAt, &task.UpdatedAt); err != nil {
			return nil, err
		}
		if lastRun.Valid {
			value := lastRun.Time
			task.LastRunAt = &value
		}
		out = append(out, task)
	}
	return out, rows.Err()
}

func (r *modelFingerprintRepository) CreateTask(ctx context.Context, task *service.ModelFingerprintTask) error {
	return r.db.QueryRowContext(ctx, `
		INSERT INTO model_fingerprint_tasks (name, model, interval_hours, api_key_id, owner_user_id, enabled)
		VALUES ($1,$2,$3,$4,$5,$6)
		RETURNING id, created_at, updated_at`,
		task.Name, task.Model, task.IntervalHours, task.APIKeyID, task.OwnerUserID, task.Enabled,
	).Scan(&task.ID, &task.CreatedAt, &task.UpdatedAt)
}

func (r *modelFingerprintRepository) UpdateTask(ctx context.Context, task *service.ModelFingerprintTask) error {
	_, err := r.db.ExecContext(ctx, `
		UPDATE model_fingerprint_tasks
		SET name = $2, model = $3, interval_hours = $4, api_key_id = $5, enabled = $6, updated_at = now()
		WHERE id = $1`,
		task.ID, task.Name, task.Model, task.IntervalHours, task.APIKeyID, task.Enabled)
	return err
}

func (r *modelFingerprintRepository) DeleteTask(ctx context.Context, id int64) error {
	_, err := r.db.ExecContext(ctx, "DELETE FROM model_fingerprint_tasks WHERE id = $1", id)
	return err
}

func (r *modelFingerprintRepository) DueTasks(ctx context.Context, now time.Time) ([]service.ModelFingerprintTask, error) {
	tasks, err := r.ListTasks(ctx)
	if err != nil {
		return nil, err
	}
	due := make([]service.ModelFingerprintTask, 0, len(tasks))
	for _, task := range tasks {
		if !task.Enabled {
			continue
		}
		if task.LastRunAt == nil || now.Sub(*task.LastRunAt) >= time.Duration(task.IntervalHours)*time.Hour {
			due = append(due, task)
		}
	}
	return due, nil
}

func (r *modelFingerprintRepository) MarkTaskRun(ctx context.Context, id int64, at time.Time, errMsg string) error {
	_, err := r.db.ExecContext(ctx, `
		UPDATE model_fingerprint_tasks SET last_run_at = $2, last_error = $3, updated_at = now() WHERE id = $1`,
		id, at, errMsg)
	return err
}
