package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/logger"
	"github.com/Wei-Shaw/sub2api/internal/util/urlvalidator"
	"go.uber.org/zap"
)

const (
	defaultImageMaxDownloadBytes int64 = 32 << 20 // 32 MiB

	// 后台「异步生图对象存储」面板里的三个转存参数：默认值 + 可调范围。
	// 前端输入框的 min/max 与这里一致，越界值在服务端再夹一次——
	// 配置畸形时宁可夹到边界，也不能让转存卡死或把上游打满。
	//
	// 超时：从上游拉取单张图片并读完 body 的最长等待时间。
	defaultImageDownloadTimeoutSeconds = 120
	minImageDownloadTimeoutSeconds     = 30
	maxImageDownloadTimeoutSeconds     = 300

	// 重试：读 body 超时或连接中断后自动重试的次数（0 = 不重试）。
	defaultImageTransferRetries = 2
	maxImageTransferRetries     = 5

	// 并发：后台同时向上游拉取转存的图片数量上限，其余排队。
	defaultImageTransferConcurrency = 3
	maxImageTransferConcurrency     = 10
)

func clampImageDownloadTimeoutSeconds(seconds int) int {
	if seconds <= 0 {
		return defaultImageDownloadTimeoutSeconds
	}
	if seconds < minImageDownloadTimeoutSeconds {
		return minImageDownloadTimeoutSeconds
	}
	if seconds > maxImageDownloadTimeoutSeconds {
		return maxImageDownloadTimeoutSeconds
	}
	return seconds
}

func clampImageTransferRetries(retries int) int {
	if retries < 0 {
		return 0
	}
	if retries > maxImageTransferRetries {
		return maxImageTransferRetries
	}
	return retries
}

func clampImageTransferConcurrency(concurrency int) int {
	if concurrency <= 0 {
		return defaultImageTransferConcurrency
	}
	if concurrency > maxImageTransferConcurrency {
		return maxImageTransferConcurrency
	}
	return concurrency
}

// ImageStorage 把图片字节写入对象存储并返回可访问 URL。
//
// 这是对象存储的可插拔抽象：适配一个新的对象存储厂商，只需实现本接口
// （例如包一个厂商 SDK），无需改动任务/网关逻辑。仓库内自带一个 S3 兼容实现
// （repository.S3ImageStorage），适用于 AWS S3 / Cloudflare R2 / 阿里云 OSS / MinIO 等。
type ImageStorage interface {
	// Save 把 data 以 key 存入对象存储，返回可下载的 URL（公开直链或 presigned 临时链接）。
	// contentType 为图片 MIME 类型，如 "image/png"。
	Save(ctx context.Context, key, contentType string, data []byte) (url string, err error)
}

// ImageResultUploader 是 ImageStorage 的上层编排器（与具体厂商无关）：
// 把上游生图响应里的每张图片（b64_json 解码 / url 下载）转存到对象存储，
// 并把响应结果改写为只含短链接的紧凑 JSON，从而避免大 base64 落 Redis。
type ImageResultUploader struct {
	storage          ImageStorage
	httpClient       *http.Client
	prefix           string
	maxDownloadBytes int64
	// retryCount 只对"可重试"的下载失败生效（超时 / 连接中断 / 上游 5xx），
	// 每次重试前等 1s、1.5s、2s……（上限 2s）。
	retryCount int
	// sem 是后台转存并发闸门；nil 表示不限并发（老构造入口 / 测试）。
	sem *imageTransferSemaphore
}

// ImageUploaderOptions 是转存行为的可调项，来自后台「异步生图对象存储」面板：
// 超时（http.Client.Timeout）、重试次数、最大并发。
type ImageUploaderOptions struct {
	MaxDownloadBytes int64
	// DownloadTimeout 为零时取默认 120s（同时夹到 30s~300s）。
	DownloadTimeout time.Duration
	// RetryCount 为零表示不重试。
	RetryCount int
	// MaxConcurrency 为零时取默认 3（同时夹到 1~10）。
	MaxConcurrency int
	// HTTPClient 非空时直接使用（测试注入用），忽略 DownloadTimeout。
	HTTPClient *http.Client
}

// NewImageResultUploader 构造一个 uploader；storage 为 nil 时 Rewrite 直接透传。
// 这是不带转存调参的旧入口：使用共享下载客户端、不重试、不限并发。
func NewImageResultUploader(storage ImageStorage, prefix string, maxDownloadBytes int64, httpClient *http.Client) *ImageResultUploader {
	if httpClient == nil {
		httpClient = defaultImageDownloadHTTPClient()
	}
	if maxDownloadBytes <= 0 {
		maxDownloadBytes = defaultImageMaxDownloadBytes
	}
	return &ImageResultUploader{
		storage:          storage,
		httpClient:       httpClient,
		prefix:           prefix,
		maxDownloadBytes: maxDownloadBytes,
	}
}

// NewImageResultUploaderWithOptions 构造一个带转存调参的 uploader。后台保存设置后
// 会重建一个实例，因此这些参数改完立即生效，不用重启进程。
func NewImageResultUploaderWithOptions(storage ImageStorage, prefix string, opts ImageUploaderOptions) *ImageResultUploader {
	maxDownloadBytes := opts.MaxDownloadBytes
	if maxDownloadBytes <= 0 {
		maxDownloadBytes = defaultImageMaxDownloadBytes
	}
	client := opts.HTTPClient
	if client == nil {
		client = newImageDownloadHTTPClientWithTimeout(http.ProxyFromEnvironment, opts.DownloadTimeout)
	}
	return &ImageResultUploader{
		storage:          storage,
		httpClient:       client,
		prefix:           prefix,
		maxDownloadBytes: maxDownloadBytes,
		retryCount:       clampImageTransferRetries(opts.RetryCount),
		sem:              sharedImageTransferSemaphore(opts.MaxConcurrency),
	}
}

// ErrImageURLNotAllowed 表示图片 url 的目的地被安全策略拒绝。
// 它是一类**永久**失败：重试同一轮也不会变通，所以调用方据此不重试。
var ErrImageURLNotAllowed = errors.New("image url host is not allowed")

// errImageURLUnusable 表示 url 本身不可用（空 url / 代理校验未配置），同样不该重试。
var errImageURLUnusable = errors.New("image url is not usable")

// imageTransferSemaphore 是后台转存并发闸门：同时在"向上游拉取 + 转存"的图片不超过容量，
// 其余排队等前面的让出槽位。排队用的仍是任务自己的 context，任务超时后立刻放弃，
// 不会把 goroutine 挂死。
type imageTransferSemaphore struct {
	slots chan struct{}
}

func (s *imageTransferSemaphore) acquire(ctx context.Context) (func(), error) {
	select {
	case s.slots <- struct{}{}:
		return func() { <-s.slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// currentImageTransferSemaphore 指向进程当前生效的闸门。
//
// 为什么不用一个全局 channel 直接改容量：改容量时要换一个 channel，
// 而在用的老任务还持有老 channel 的槽位。让每个 uploader 绑定创建时那一个，
// 释放自然落到自己那个 channel 上——既不会死锁，也不会把老任务的槽位算丢。
var currentImageTransferSemaphore atomic.Pointer[imageTransferSemaphore]

// sharedImageTransferSemaphore 返回容量为 limit 的进程级闸门；容量变了就换一个新的。
func sharedImageTransferSemaphore(limit int) *imageTransferSemaphore {
	limit = clampImageTransferConcurrency(limit)
	for {
		current := currentImageTransferSemaphore.Load()
		if current != nil && cap(current.slots) == limit {
			return current
		}
		next := &imageTransferSemaphore{slots: make(chan struct{}, limit)}
		if currentImageTransferSemaphore.CompareAndSwap(current, next) {
			return next
		}
	}
}

// acquireTransferSlot 取一个转存槽位；uploader 没配闸门（旧入口 / 测试）时直接放行。
func (u *ImageResultUploader) acquireTransferSlot(ctx context.Context) (func(), error) {
	if u == nil || u.sem == nil {
		return func() {}, nil
	}
	return u.sem.acquire(ctx)
}

// defaultImageDownloadHTTPClient 是进程内共享的图片下载客户端，复用连接池。
var defaultImageDownloadHTTPClient = sync.OnceValue(func() *http.Client {
	return newImageDownloadHTTPClient(http.ProxyFromEnvironment)
})

// newImageDownloadHTTPClient 返回只允许下载公网目的地的客户端（默认超时）。
func newImageDownloadHTTPClient(proxy func(*http.Request) (*url.URL, error)) *http.Client {
	return newImageDownloadHTTPClientWithTimeout(proxy, 0)
}

// newImageDownloadHTTPClientWithTimeout 同 newImageDownloadHTTPClient，但总超时按后台设置来。
//
// http.Client.Timeout 覆盖"发请求 + 读完 body"整段，正好对应面板上
// 「图片下载/转存超时」的含义：上游偶尔挂起连接时，请求到点就断，不再无限等。
//
// 客户端只允许下载公网目的地。图片 url 来自上游响应，是不可信输入：目的地为 localhost、
// 回环、私网、链路本地、云元数据等地址时一律拒绝，重定向的每一跳都经同一 RoundTrip 校验。
// 不经代理时在 socket 层校验真实连接 IP（防 DNS rebinding）；经环境代理时由代理解析目标，
// 只能在发出前校验本地解析结果。
func newImageDownloadHTTPClientWithTimeout(proxy func(*http.Request) (*url.URL, error), timeout time.Duration) *http.Client {
	// 默认 120s，并且一律夹到 30s~300s：畸形配置宁可走边界值，
	// 也不能让一个 3s 的超时把所有转存都判失败。
	seconds := int(timeout / time.Second)
	if timeout <= 0 {
		seconds = 0
	}
	timeout = time.Duration(clampImageDownloadTimeoutSeconds(seconds)) * time.Second
	direct := newImageDownloadBaseTransport(imageDownloadDialControl)
	proxied := newImageDownloadBaseTransport(nil)
	proxied.Proxy = proxy
	return &http.Client{
		Timeout:   timeout,
		Transport: &imageDownloadTransport{direct: direct, proxied: proxied, proxy: proxy, resolvesPrivate: isPrivateOrLoopbackHost},
	}
}

// newImageDownloadBaseTransport 返回与 http.DefaultTransport 参数一致、但不带代理的 Transport。
// control 非空时在每个 socket 连接前校验目标地址。
func newImageDownloadBaseTransport(control func(network, address string, c syscall.RawConn) error) *http.Transport {
	dialer := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second, Control: control}
	return &http.Transport{
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
}

// imageDownloadDialControl 拒绝连接到非公网 IP。address 是 DNS 解析后的真实连接地址，
// 多个解析结果时 Dialer 会跳过被拒地址继续尝试下一个。
func imageDownloadDialControl(_, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	if ip := net.ParseIP(stripIPv6Zone(host)); ip == nil || isPrivateIP(ip) {
		return &net.AddrError{Err: "address not allowed for image download", Addr: address}
	}
	return nil
}

// imageDownloadTransport 按请求是否走环境代理分派到对应 Transport，并在发出前拒绝非公网目的地。
type imageDownloadTransport struct {
	direct  http.RoundTripper
	proxied http.RoundTripper
	proxy   func(*http.Request) (*url.URL, error)
	// resolvesPrivate 报告 host 的本地解析结果是否含非公网地址，仅用于经代理的请求。
	resolvesPrivate func(ctx context.Context, host string) (bool, error)
}

func (t *imageDownloadTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	next, err := t.route(req)
	if err != nil {
		if req.Body != nil {
			_ = req.Body.Close()
		}
		return nil, err
	}
	return next.RoundTrip(req)
}

func (t *imageDownloadTransport) route(req *http.Request) (http.RoundTripper, error) {
	if req.URL == nil {
		return nil, fmt.Errorf("%w: url is empty", errImageURLUnusable)
	}
	host := req.URL.Hostname()
	if isBlockedImageDownloadHost(host) {
		return nil, fmt.Errorf("%w: %s", ErrImageURLNotAllowed, host)
	}
	var proxyURL *url.URL
	if t.proxy != nil {
		var err error
		if proxyURL, err = t.proxy(req); err != nil {
			return nil, err
		}
	}
	if proxyURL == nil {
		return t.direct, nil
	}
	if t.resolvesPrivate == nil {
		return nil, fmt.Errorf("%w: image download proxy host check is not configured", errImageURLUnusable)
	}
	blocked, err := t.resolvesPrivate(req.Context(), host)
	if err != nil {
		return nil, fmt.Errorf("resolve image url host: %w", err)
	}
	if blocked {
		return nil, fmt.Errorf("%w: %s", ErrImageURLNotAllowed, host)
	}
	return t.proxied, nil
}

// isBlockedImageDownloadHost 报告 host 是否为空、被拒绝的主机名，或非公网 IP 字面量。
// 域名的解析结果由 socket 层或代理分支再校验。
func isBlockedImageDownloadHost(host string) bool {
	host = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if urlvalidator.IsBlockedHost(host) || isBlockedHostname(host) {
		return true
	}
	if ip := net.ParseIP(stripIPv6Zone(host)); ip != nil {
		return isPrivateIP(ip)
	}
	return false
}

// stripIPv6Zone 去掉 IPv6 字面量的 zone（如 fe80::1%eth0），使其可被 net.ParseIP 解析。
func stripIPv6Zone(host string) string {
	if i := strings.LastIndexByte(host, '%'); i >= 0 {
		return host[:i]
	}
	return host
}

// Rewrite 将 result（上游生图响应 JSON）里的每张图片转存到对象存储，
// 返回改写后的紧凑结果（data[i].url 指向对象存储，b64_json 被移除）。
// 任一图片转存失败即返回 error（调用方据此将任务标记为失败，绝不把大 blob 落 Redis）。
func (u *ImageResultUploader) Rewrite(ctx context.Context, taskID string, result json.RawMessage) (json.RawMessage, error) {
	if u == nil || u.storage == nil {
		return result, nil
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(result, &top); err != nil {
		return nil, fmt.Errorf("parse image response: %w", err)
	}
	rawData, ok := top["data"]
	if !ok {
		// 没有 data 数组（结构不符合预期），保持原样返回，交由上层决定。
		return result, nil
	}
	var items []map[string]json.RawMessage
	if err := json.Unmarshal(rawData, &items); err != nil {
		return nil, fmt.Errorf("parse image response data: %w", err)
	}
	if len(items) == 0 {
		return result, nil
	}
	for i, item := range items {
		url, err := u.transferImage(ctx, taskID, i, item)
		if err != nil {
			return nil, err
		}
		urlRaw, err := json.Marshal(url)
		if err != nil {
			return nil, fmt.Errorf("image %d: encode url: %w", i, err)
		}
		item["url"] = urlRaw
		delete(item, "b64_json")
		items[i] = item
	}
	newData, err := json.Marshal(items)
	if err != nil {
		return nil, fmt.Errorf("encode image response data: %w", err)
	}
	top["data"] = newData
	out, err := json.Marshal(top)
	if err != nil {
		return nil, fmt.Errorf("encode image response: %w", err)
	}
	return out, nil
}

// transferImage 转存单张图片：先排队拿一个并发槽位，再"取字节 → 写对象存储"，
// 然后立刻让出槽位。槽位不让的话，10 张图的响应会把闸门占满整个任务时长。
func (u *ImageResultUploader) transferImage(ctx context.Context, taskID string, index int, item map[string]json.RawMessage) (string, error) {
	release, err := u.acquireTransferSlot(ctx)
	if err != nil {
		return "", fmt.Errorf("image %d: wait for a transfer slot: %w", index, err)
	}
	defer release()

	data, contentType, err := u.fetchImageBytes(ctx, item)
	if err != nil {
		return "", fmt.Errorf("image %d: %w", index, err)
	}
	key := u.buildKey(taskID, index, contentType)
	url, err := u.storage.Save(ctx, key, contentType, data)
	if err != nil {
		return "", fmt.Errorf("image %d: upload to object storage: %w", index, err)
	}
	return url, nil
}

func (u *ImageResultUploader) fetchImageBytes(ctx context.Context, item map[string]json.RawMessage) ([]byte, string, error) {
	if raw, ok := item["b64_json"]; ok {
		var b64 string
		if err := json.Unmarshal(raw, &b64); err == nil {
			if b64 = strings.TrimSpace(b64); b64 != "" {
				data, err := base64.StdEncoding.DecodeString(b64)
				if err != nil {
					return nil, "", fmt.Errorf("decode b64_json: %w", err)
				}
				return data, detectImageContentType(data), nil
			}
		}
	}
	if raw, ok := item["url"]; ok {
		var rawURL string
		if err := json.Unmarshal(raw, &rawURL); err == nil {
			if rawURL = strings.TrimSpace(rawURL); rawURL != "" {
				if len(rawURL) >= len("data:") && strings.EqualFold(rawURL[:len("data:")], "data:") {
					return u.decodeImageDataURL(rawURL)
				}
				return u.downloadWithRetry(ctx, rawURL)
			}
		}
	}
	return nil, "", errors.New("image item has neither b64_json nor url")
}

func (u *ImageResultUploader) decodeImageDataURL(rawURL string) ([]byte, string, error) {
	header, payload, ok := strings.Cut(rawURL[len("data:"):], ",")
	if !ok {
		return nil, "", errors.New("decode image data URL: missing comma separator")
	}

	parts := strings.Split(header, ";")
	if strings.TrimSpace(parts[0]) == "" {
		return nil, "", errors.New("decode image data URL: missing media type")
	}
	base64Index := len(parts) - 1
	if base64Index < 1 || !strings.EqualFold(strings.TrimSpace(parts[base64Index]), "base64") {
		for i := 1; i < base64Index; i++ {
			if strings.EqualFold(strings.TrimSpace(parts[i]), "base64") {
				return nil, "", errors.New("decode image data URL: base64 marker must be the final header token")
			}
		}
		return nil, "", errors.New("decode image data URL: payload is not base64 encoded")
	}
	for i := 1; i < base64Index; i++ {
		if strings.EqualFold(strings.TrimSpace(parts[i]), "base64") {
			return nil, "", errors.New("decode image data URL: duplicate base64 marker")
		}
	}
	mediaTypeHeader := strings.Join(parts[:base64Index], ";")
	declaredType, _, err := mime.ParseMediaType(mediaTypeHeader)
	if err != nil {
		return nil, "", fmt.Errorf("decode image data URL: invalid media type: %w", err)
	}
	declaredType = strings.ToLower(declaredType)
	if !strings.HasPrefix(declaredType, "image/") {
		return nil, "", fmt.Errorf("decode image data URL: media type %q is not an image", declaredType)
	}

	limit := u.maxDownloadBytes
	if limit <= 0 {
		limit = defaultImageMaxDownloadBytes
	}
	decoder := base64.NewDecoder(base64.StdEncoding, strings.NewReader(payload))
	data, err := io.ReadAll(io.LimitReader(decoder, limit+1))
	if err != nil {
		return nil, "", fmt.Errorf("decode image data URL base64 payload: %w", err)
	}
	if int64(len(data)) > limit {
		return nil, "", fmt.Errorf("decoded image data URL exceeds %d bytes", limit)
	}

	contentType := detectedImageContentType(data)
	if contentType == "" {
		contentType = declaredType
	}
	return data, contentType, nil
}

// imageDownloadError 标记一次下载失败是否值得重试。
//
// 值得重试的只有"下一次可能就好了"的：读 body 超时、连接被断、上游 5xx。
// 永久性的（私网/被拒主机、4xx、超过字节上限、正文不是图片）重试只会浪费时间，
// 还多打一次上游，所以直接判死。
type imageDownloadError struct {
	err       error
	retryable bool
}

func (e *imageDownloadError) Error() string { return e.err.Error() }

func (e *imageDownloadError) Unwrap() error { return e.err }

func retryableImageDownload(err error) error {
	return &imageDownloadError{err: err, retryable: true}
}

func permanentImageDownload(err error) error {
	return &imageDownloadError{err: err, retryable: false}
}

func isRetryableImageDownloadError(err error) bool {
	var dlErr *imageDownloadError
	if errors.As(err, &dlErr) {
		return dlErr.retryable
	}
	return false
}

// imageDownloadRetryDelay 是第 attempt 次重试前的等待时长：1s、1.5s、2s，之后封顶 2s。
func imageDownloadRetryDelay(attempt int) time.Duration {
	delay := time.Duration(1000+500*attempt) * time.Millisecond
	if delay > 2*time.Second {
		return 2 * time.Second
	}
	return delay
}

// downloadWithRetry 在可重试的失败上重试 retryCount 次（总尝试次数 = retryCount + 1）。
// 每次重试前等 1~2 秒；任务 context 到期就停手，把最后一次的错误返回给上层。
func (u *ImageResultUploader) downloadWithRetry(ctx context.Context, rawURL string) ([]byte, string, error) {
	attempts := 1
	if u != nil && u.retryCount > 0 {
		attempts += u.retryCount
	}
	var lastErr error
	for attempt := 0; attempt < attempts; attempt++ {
		if attempt > 0 {
			timer := time.NewTimer(imageDownloadRetryDelay(attempt - 1))
			select {
			case <-timer.C:
			case <-ctx.Done():
				timer.Stop()
				return nil, "", lastErr
			}
		}
		data, contentType, err := u.download(ctx, rawURL)
		if err == nil {
			return data, contentType, nil
		}
		lastErr = err
		if !isRetryableImageDownloadError(err) {
			break
		}
		// 留一条 warn 日志：上线后可以用它确认"重试真的用上了"，
		// 而不是只看任务成功/失败这种结果层面的信号。
		if attempt+1 < attempts {
			logger.L().Warn("image_storage.download_retry",
				zap.Int("attempt", attempt+1),
				zap.Int("max_attempts", attempts),
				zap.String("url_host", rawURLHost(rawURL)),
				zap.Error(err))
		}
	}
	return nil, "", lastErr
}

// rawURLHost 只取 host 写日志，避免把带签名的完整图片 url 落到日志里。
func rawURLHost(rawURL string) string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ""
	}
	return parsed.Host
}

func (u *ImageResultUploader) download(ctx context.Context, rawURL string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, "", permanentImageDownload(fmt.Errorf("build download request: %w", err))
	}
	resp, err := u.httpClient.Do(req)
	if err != nil {
		// 安全策略拒绝（私网/被拒主机、空 url）不会因为重试就变通，直接判永久失败。
		if errors.Is(err, ErrImageURLNotAllowed) || errors.Is(err, errImageURLUnusable) {
			return nil, "", permanentImageDownload(fmt.Errorf("download image: %w", err))
		}
		return nil, "", retryableImageDownload(fmt.Errorf("download image: %w", err))
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		statusErr := fmt.Errorf("download image: unexpected status %d", resp.StatusCode)
		if resp.StatusCode >= http.StatusInternalServerError ||
			resp.StatusCode == http.StatusRequestTimeout ||
			resp.StatusCode == http.StatusTooManyRequests {
			return nil, "", retryableImageDownload(statusErr)
		}
		return nil, "", permanentImageDownload(statusErr)
	}
	limit := u.maxDownloadBytes
	if limit <= 0 {
		limit = defaultImageMaxDownloadBytes
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, "", retryableImageDownload(fmt.Errorf("read image body: %w", err))
	}
	if int64(len(data)) > limit {
		return nil, "", permanentImageDownload(fmt.Errorf("downloaded image exceeds %d bytes", limit))
	}
	contentType := strings.ToLower(strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0]))
	if !strings.HasPrefix(contentType, "image/") {
		// 声明与嗅探都不是图片时拒绝，避免把任意响应体（内部接口的 JSON/HTML 等）转存给租户。
		if contentType = detectedImageContentType(data); contentType == "" {
			return nil, "", permanentImageDownload(errors.New("download image: content is not an image"))
		}
	}
	return data, contentType, nil
}

func (u *ImageResultUploader) buildKey(taskID string, index int, contentType string) string {
	return u.prefix + taskID + "-" + strconv.Itoa(index) + extensionForContentType(contentType)
}

func detectImageContentType(data []byte) string {
	if ct := detectedImageContentType(data); ct != "" {
		return ct
	}
	return "image/png"
}

func detectedImageContentType(data []byte) string {
	ct := strings.TrimSpace(strings.Split(http.DetectContentType(data), ";")[0])
	if strings.HasPrefix(ct, "image/") {
		return ct
	}
	return ""
}

func extensionForContentType(ct string) string {
	switch {
	case strings.Contains(ct, "png"):
		return ".png"
	case strings.Contains(ct, "jpeg"), strings.Contains(ct, "jpg"):
		return ".jpg"
	case strings.Contains(ct, "webp"):
		return ".webp"
	case strings.Contains(ct, "gif"):
		return ".gif"
	default:
		return ".png"
	}
}
