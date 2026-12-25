package service

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// 指纹检测历史与定时任务。
//
// 历史对所有登录用户可见（页面上会显示"谁跑的"），任务只有管理员能创建；
// 任务执行时用任务绑定的那个 API Key 走本平台网关，费用照常从该 Key 的主人的余额扣。

// ModelFingerprintRun 是一次指纹检测的记录。
type ModelFingerprintRun struct {
	ID             int64                        `json:"id"`
	UserID         int64                        `json:"user_id"`
	Username       string                       `json:"username"`
	Model          string                       `json:"model"`
	Decision       string                       `json:"decision"`
	Prediction     string                       `json:"prediction"`
	PredictionName string                       `json:"prediction_name"`
	Family         string                       `json:"family"`
	FamilyName     string                       `json:"family_name"`
	Probability    *float64                     `json:"probability"`
	BankBuiltAt    string                       `json:"bank_built_at"`
	TotalTokens    int                          `json:"total_tokens"`
	LatencyMs      int                          `json:"latency_ms"`
	Candidates     []ModelDoctorCandidate       `json:"candidates,omitempty"`
	Samples        []ModelDoctorFingerprintSample `json:"samples,omitempty"`
	CreatedAt      time.Time                    `json:"created_at"`

	APIKeyID *int64 `json:"api_key_id,omitempty"`
	TaskID   *int64 `json:"task_id,omitempty"`
}

// ModelFingerprintTask 是管理员的定时检测任务。
type ModelFingerprintTask struct {
	ID            int64      `json:"id"`
	Name          string     `json:"name"`
	Model         string     `json:"model"`
	IntervalHours int        `json:"interval_hours"`
	APIKeyID      int64      `json:"api_key_id"`
	OwnerUserID   int64      `json:"owner_user_id"`
	Enabled       bool       `json:"enabled"`
	LastRunAt     *time.Time `json:"last_run_at"`
	LastError     string     `json:"last_error"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
}

// ModelFingerprintRepository 是仓储接口。
type ModelFingerprintRepository interface {
	CreateRun(ctx context.Context, run *ModelFingerprintRun) error
	ListRuns(ctx context.Context, model string, limit int) ([]ModelFingerprintRun, error)
	ListTasks(ctx context.Context) ([]ModelFingerprintTask, error)
	CreateTask(ctx context.Context, task *ModelFingerprintTask) error
	UpdateTask(ctx context.Context, task *ModelFingerprintTask) error
	DeleteTask(ctx context.Context, id int64) error
	DueTasks(ctx context.Context, now time.Time) ([]ModelFingerprintTask, error)
	MarkTaskRun(ctx context.Context, id int64, at time.Time, errMsg string) error
}

// ModelFingerprintService 负责历史与任务的业务逻辑。
type ModelFingerprintService struct {
	repo     ModelFingerprintRepository
	doctor   *ModelDoctorService
	keys     *APIKeyService
	port     int
	now      func() time.Time
}

// NewModelFingerprintService 构造服务。
func NewModelFingerprintService(repo ModelFingerprintRepository, doctor *ModelDoctorService, keys *APIKeyService, port int) *ModelFingerprintService {
	return &ModelFingerprintService{repo: repo, doctor: doctor, keys: keys, port: port, now: time.Now}
}

// LocalBaseURL 是定时任务访问自己网关用的地址。
func (s *ModelFingerprintService) LocalBaseURL() string {
	port := s.port
	if port <= 0 {
		port = 8080
	}
	return fmt.Sprintf("http://127.0.0.1:%d", port)
}

// RunAndRecord 跑一次指纹检测并落库。
func (s *ModelFingerprintService) RunAndRecord(ctx context.Context, userID int64, username string, apiKeyID *int64, apiKey, model string, baseURL string, taskID *int64) (*ModelDoctorFingerprintResult, error) {
	result, err := s.doctor.Fingerprint(ctx, ModelDoctorFingerprintRequest{
		BaseURL: baseURL,
		APIKey:  apiKey,
		Model:   model,
	})
	if err != nil {
		return nil, err
	}

	run := &ModelFingerprintRun{
		UserID:         userID,
		Username:       username,
		Model:          model,
		Decision:       result.Decision,
		Prediction:     result.Prediction,
		PredictionName: result.PredictionName,
		Family:         result.FamilyPrediction,
		FamilyName:     result.FamilyPredictionName,
		Probability:    result.Probability,
		BankBuiltAt:    result.BankBuiltAt,
		Candidates:     result.Candidates,
		Samples:        result.Samples,
		APIKeyID:       apiKeyID,
		TaskID:         taskID,
	}
	for _, sample := range result.Samples {
		run.TotalTokens += sample.TotalTokens
		if sample.LatencyMs > run.LatencyMs {
			run.LatencyMs = sample.LatencyMs
		}
	}
	if err := s.repo.CreateRun(ctx, run); err != nil {
		// 落库失败不影响本次结果，页面上至少能看到结论
		return result, nil
	}
	return result, nil
}

// History 返回历史记录（model 为空表示全部）。
func (s *ModelFingerprintService) History(ctx context.Context, model string, limit int) ([]ModelFingerprintRun, error) {
	return s.repo.ListRuns(ctx, strings.TrimSpace(model), limit)
}

// Tasks 返回全部定时任务。
func (s *ModelFingerprintService) Tasks(ctx context.Context) ([]ModelFingerprintTask, error) {
	return s.repo.ListTasks(ctx)
}

// CreateTask 新建任务。
func (s *ModelFingerprintService) CreateTask(ctx context.Context, task *ModelFingerprintTask) error {
	if task.Model == "" {
		return fmt.Errorf("缺少模型")
	}
	if task.IntervalHours < 1 || task.IntervalHours > 24*30 {
		return fmt.Errorf("间隔需在 1 小时到 720 小时之间")
	}
	if task.APIKeyID <= 0 {
		return fmt.Errorf("缺少 API Key")
	}
	if task.Name == "" {
		task.Name = task.Model
	}
	return s.repo.CreateTask(ctx, task)
}

// UpdateTask 更新任务。
func (s *ModelFingerprintService) UpdateTask(ctx context.Context, task *ModelFingerprintTask) error {
	return s.repo.UpdateTask(ctx, task)
}

// DeleteTask 删除任务。
func (s *ModelFingerprintService) DeleteTask(ctx context.Context, id int64) error {
	return s.repo.DeleteTask(ctx, id)
}

// RunTaskNow 立即执行一个任务。
func (s *ModelFingerprintService) RunTaskNow(ctx context.Context, id int64) (*ModelDoctorFingerprintResult, error) {
	tasks, err := s.repo.ListTasks(ctx)
	if err != nil {
		return nil, err
	}
	var target *ModelFingerprintTask
	for i := range tasks {
		if tasks[i].ID == id {
			target = &tasks[i]
			break
		}
	}
	if target == nil {
		return nil, fmt.Errorf("任务不存在")
	}
	return s.runTask(ctx, *target)
}

func (s *ModelFingerprintService) runTask(ctx context.Context, task ModelFingerprintTask) (*ModelDoctorFingerprintResult, error) {
	key, err := s.keys.GetByID(ctx, task.APIKeyID)
	if err != nil || key == nil {
		_ = s.repo.MarkTaskRun(ctx, task.ID, s.now(), "API Key 不可用")
		return nil, fmt.Errorf("API Key 不可用")
	}
	apiKeyID := task.APIKeyID
	taskID := task.ID
	result, runErr := s.RunAndRecord(ctx, task.OwnerUserID, "定时任务："+task.Name, &apiKeyID, key.Key, task.Model, s.LocalBaseURL(), &taskID)
	if runErr != nil {
		_ = s.repo.MarkTaskRun(ctx, task.ID, s.now(), runErr.Error())
		return nil, runErr
	}
	_ = s.repo.MarkTaskRun(ctx, task.ID, s.now(), "")
	return result, nil
}

// StartTaskRunner 每 5 分钟检查一次到期的任务。
func (s *ModelFingerprintService) StartTaskRunner(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Minute):
		}
		for {
			due, err := s.repo.DueTasks(ctx, s.now())
			if err == nil {
				for _, task := range due {
					_, _ = s.runTask(ctx, task)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}
