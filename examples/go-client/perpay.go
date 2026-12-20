// SPDX-License-Identifier: MIT

// Package perpay 提供零外部依赖的 PerPay Native v2 Go 参考客户端与 Webhook 验签工具。
package perpay

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	MaxResponseBytes    = 256 * 1024
	MaxWebhookBytes     = 128 * 1024
	MaxClockSkewSeconds = 300
)

var (
	uuidV4RE          = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	siteOrClientIDRE  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$`)
	merchantNoRE      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	apiSecretRE       = regexp.MustCompile(`^pp_api_[A-Za-z0-9_-]{43}$`)
	webhookSecretRE   = regexp.MustCompile(`^pp_wh_[A-Za-z0-9_-]{43}$`)
	nonceRE           = regexp.MustCompile(`^[A-Za-z0-9._-]{16,64}$`)
	targetRE          = regexp.MustCompile(`^/api/v2/[!-~]+$`)
	timestampRE       = regexp.MustCompile(`^[1-9][0-9]{0,11}$`)
	attemptRE         = regexp.MustCompile(`^[1-9][0-9]{0,8}$`)
	signatureHeaderRE = regexp.MustCompile(`^v2=[0-9a-f]{64}(?:, *v2=[0-9a-f]{64})?$`)
	jsonContentTypeRE = regexp.MustCompile(`(?i)^application/json(?:;|$)`)
)

// Error 表示客户端校验、网络或上游业务错误。
type Error struct {
	Status     int
	Message    string
	Code       string
	Retryable  bool
	Hint       string
	RetryAfter string
	RequestID  string
	RawBody    map[string]any
}

func (e *Error) Error() string { return e.Message }

// SignOptions 控制原生请求签名参数。Timestamp 与 Nonce 为空时自动生成。
type SignOptions struct {
	ClientID  string
	KeyID     string
	Secret    string
	Method    string
	Target    string
	Body      []byte
	Timestamp string
	Nonce     string
}

// WebhookResult 为 Webhook v2 验签后的结果。
type WebhookResult struct {
	Event              map[string]any
	DeliveryID         string
	Digest             string
	Test               bool
	IgnoredFutureEvent bool
}

// Client 为 PerPay Native v2 HTTP 客户端。
type Client struct {
	Origin     string
	SiteID     string
	ClientID   string
	KeyID      string
	Secret     string
	HTTPClient *http.Client
}

// NewClient 校验配置并创建禁用自动重定向的 Native v2 客户端。
func NewClient(rawURL, siteID, clientID, keyID, secret string) (*Client, error) {
	origin, err := NormalizeOrigin(rawURL)
	if err != nil {
		return nil, err
	}
	if !siteOrClientIDRE.MatchString(siteID) {
		return nil, errors.New("site_id 格式无效")
	}
	if !siteOrClientIDRE.MatchString(clientID) {
		return nil, errors.New("client_id 格式无效")
	}
	if !uuidV4RE.MatchString(keyID) {
		return nil, errors.New("key_id 必须是小写 UUIDv4")
	}
	if !apiSecretRE.MatchString(secret) {
		return nil, errors.New("PERPAY_API_SECRET 必须包含完整前缀")
	}
	return &Client{
		Origin:   origin,
		SiteID:   siteID,
		ClientID: clientID,
		KeyID:    keyID,
		Secret:   secret,
		HTTPClient: &http.Client{
			Timeout: 10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

// NormalizeOrigin 仅允许 HTTPS 来源；本机回环地址可使用 HTTP。
func NormalizeOrigin(raw string) (string, error) {
	if strings.ContainsAny(raw, "?#") {
		return "", errors.New("PERPAY_URL 不能包含查询参数或片段")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Hostname() == "" || u.User != nil || (u.Path != "" && u.Path != "/") {
		return "", errors.New("PERPAY_URL 只能填写不含路径和凭据的来源地址")
	}
	host := u.Hostname()
	isLoopback := host == "127.0.0.1" || host == "localhost" || host == "::1"
	if u.Scheme != "https" && !(u.Scheme == "http" && isLoopback) {
		return "", errors.New("PERPAY_URL 必须使用 HTTPS（本机回环可使用 HTTP）")
	}
	return u.Scheme + "://" + u.Host, nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func hmacHex(secret, material string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(material))
	return "v2=" + hex.EncodeToString(mac.Sum(nil))
}

func randomNonce() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func isHexDigit(b byte) bool {
	return (b >= '0' && b <= '9') || (b >= 'a' && b <= 'f') || (b >= 'A' && b <= 'F')
}

func isValidTarget(target string) bool {
	if !targetRE.MatchString(target) || strings.ContainsAny(target, "#\\") {
		return false
	}
	for i := 0; i < len(target); i++ {
		if target[i] == '%' && (i+2 >= len(target) || !isHexDigit(target[i+1]) || !isHexDigit(target[i+2])) {
			return false
		}
	}
	return true
}

// SignRequest 按原始请求路径、查询串与 UTF-8 正文字节生成 Native v2 签名头。
func SignRequest(opts SignOptions) (http.Header, error) {
	if !siteOrClientIDRE.MatchString(opts.ClientID) {
		return nil, errors.New("client_id 格式无效")
	}
	if !uuidV4RE.MatchString(opts.KeyID) {
		return nil, errors.New("key_id 必须是小写 UUIDv4")
	}
	if !apiSecretRE.MatchString(opts.Secret) {
		return nil, errors.New("PERPAY_API_SECRET 必须包含完整前缀")
	}
	if opts.Method != http.MethodGet && opts.Method != http.MethodPost {
		return nil, errors.New("仅支持 GET 或 POST")
	}
	if !isValidTarget(opts.Target) {
		return nil, errors.New("target 必须是合法的 /api/v2/... 相对路径与查询串")
	}
	nonce := opts.Nonce
	if nonce == "" {
		var err error
		nonce, err = randomNonce()
		if err != nil {
			return nil, err
		}
	}
	if !nonceRE.MatchString(nonce) {
		return nil, errors.New("nonce 格式无效")
	}
	ts := opts.Timestamp
	if ts == "" {
		ts = strconv.FormatInt(time.Now().Unix(), 10)
	}
	if !timestampRE.MatchString(ts) {
		return nil, errors.New("timestamp 必须是 Unix 秒整数")
	}
	digest := sha256Hex(opts.Body)
	material := strings.Join([]string{
		"perpay:api:v2", opts.ClientID, opts.KeyID, ts, nonce, opts.Method, opts.Target, digest,
	}, "\n")
	h := http.Header{}
	h.Set("X-PerPay-Client-Id", opts.ClientID)
	h.Set("X-PerPay-Key-Id", opts.KeyID)
	h.Set("X-PerPay-Timestamp", ts)
	h.Set("X-PerPay-Nonce", nonce)
	h.Set("X-PerPay-Signature", hmacHex(opts.Secret, material))
	if len(opts.Body) > 0 {
		h.Set("Content-Type", "application/json")
	}
	return h, nil
}

func singleHeader(h http.Header, name string) (string, bool) {
	vals := h.Values(name)
	if len(vals) != 1 {
		return "", false
	}
	return vals[0], true
}

func parseStrictJSONObject(raw []byte, status int) (map[string]any, error) {
	if !utf8.Valid(raw) {
		return nil, &Error{Status: status, Message: "正文不是有效的 UTF-8"}
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := checkNoDuplicateKeys(dec); err != nil {
		return nil, &Error{Status: status, Message: fmt.Sprintf("无效的 JSON 正文: %v", err)}
	}
	if tok, err := dec.Token(); err != io.EOF {
		return nil, &Error{Status: status, Message: fmt.Sprintf("JSON 尾部存在多余内容: %v", tok)}
	}
	var obj map[string]any
	d2 := json.NewDecoder(bytes.NewReader(raw))
	d2.UseNumber()
	if err := d2.Decode(&obj); err != nil || obj == nil {
		return nil, &Error{Status: status, Message: "正文必须是 JSON 对象"}
	}
	return obj, nil
}

func checkNoDuplicateKeys(dec *json.Decoder) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	delim, ok := tok.(json.Delim)
	if !ok {
		return nil
	}
	switch delim {
	case '{':
		seen := map[string]struct{}{}
		for dec.More() {
			kTok, err := dec.Token()
			if err != nil {
				return err
			}
			key, ok := kTok.(string)
			if !ok {
				return errors.New("对象键不是字符串")
			}
			if _, exists := seen[key]; exists {
				return fmt.Errorf("重复的 JSON 键: %s", key)
			}
			seen[key] = struct{}{}
			if err := checkNoDuplicateKeys(dec); err != nil {
				return err
			}
		}
		_, err := dec.Token()
		return err
	case '[':
		for dec.More() {
			if err := checkNoDuplicateKeys(dec); err != nil {
				return err
			}
		}
		_, err := dec.Token()
		return err
	default:
		return errors.New("意外的 JSON 分隔符")
	}
}

func isSafeJSONInt(v any) bool {
	num, ok := v.(json.Number)
	if !ok {
		return false
	}
	_, err := num.Int64()
	return err == nil
}

// VerifyWebhook 校验 Webhook v2 原始字节签名（支持双签宽限期）、时钟偏差与事件归属。
func VerifyWebhook(headers http.Header, body []byte, secret, siteID string, now time.Time) (*WebhookResult, error) {
	if !siteOrClientIDRE.MatchString(siteID) {
		return nil, errors.New("site_id 格式无效")
	}
	if !webhookSecretRE.MatchString(secret) {
		return nil, errors.New("PERPAY_WEBHOOK_SECRET 必须包含完整前缀")
	}
	if len(body) > MaxWebhookBytes {
		return nil, &Error{Status: http.StatusRequestEntityTooLarge, Message: "通知正文超过 128 KiB 上限"}
	}
	hSite, ok1 := singleHeader(headers, "X-PerPay-Webhook-Site-Id")
	tsStr, ok2 := singleHeader(headers, "X-PerPay-Webhook-Timestamp")
	deliveryID, ok3 := singleHeader(headers, "X-PerPay-Webhook-Delivery-Id")
	eventID, ok4 := singleHeader(headers, "X-PerPay-Webhook-Event-Id")
	attempt, ok5 := singleHeader(headers, "X-PerPay-Webhook-Attempt")
	sigHeader, ok6 := singleHeader(headers, "X-PerPay-Webhook-Signature")
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 || !ok6 ||
		hSite != siteID || !uuidV4RE.MatchString(deliveryID) || !uuidV4RE.MatchString(eventID) ||
		!timestampRE.MatchString(tsStr) || !attemptRE.MatchString(attempt) || !signatureHeaderRE.MatchString(sigHeader) {
		return nil, &Error{Status: http.StatusUnauthorized, Message: "通知头部缺失、重复或格式无效"}
	}
	digest := sha256Hex(body)
	material := strings.Join([]string{
		"perpay:webhook:v2", siteID, tsStr, deliveryID, eventID, attempt, digest,
	}, "\n")
	expected := []byte(hmacHex(secret, material))
	matched := false
	for _, part := range strings.Split(sigHeader, ",") {
		if hmac.Equal(expected, []byte(strings.TrimSpace(part))) {
			matched = true
			break
		}
	}
	if !matched {
		return nil, &Error{Status: http.StatusUnauthorized, Message: "通知签名不正确"}
	}
	ts, _ := strconv.ParseInt(tsStr, 10, 64)
	diff := now.Unix() - ts
	if diff < 0 {
		diff = -diff
	}
	if diff > MaxClockSkewSeconds {
		return nil, &Error{Status: http.StatusServiceUnavailable, Message: "通知时间偏差超过 300 秒"}
	}
	event, err := parseStrictJSONObject(body, http.StatusBadRequest)
	if err != nil {
		return nil, err
	}
	eventType, _ := event["event_type"].(string)
	if event["schema"] != "perpay:event:v2" || event["site_id"] != siteID ||
		event["event_id"] != eventID || !isSafeJSONInt(event["occurred_at_ms"]) || eventType == "" {
		return nil, &Error{Status: http.StatusUnprocessableEntity, Message: "通知格式、网站或事件编号与请求头不匹配"}
	}
	if eventType == "WEBHOOK_TEST" {
		for k := range event {
			switch k {
			case "schema", "event_id", "event_type", "site_id", "occurred_at_ms":
			default:
				return nil, &Error{Status: http.StatusUnprocessableEntity, Message: "测试通知不能包含订单字段"}
			}
		}
		return &WebhookResult{Event: event, DeliveryID: deliveryID, Digest: digest, Test: true}, nil
	}
	if eventType != "PAYMENT_CONFIRMED" && eventType != "PAYMENT_DISPUTED" {
		return &WebhookResult{Event: event, DeliveryID: deliveryID, Digest: digest, IgnoredFutureEvent: true}, nil
	}
	opID, _ := event["financial_operation_id"].(string)
	if !uuidV4RE.MatchString(opID) {
		return nil, &Error{Status: http.StatusUnprocessableEntity, Message: "缺少有效的 financial_operation_id"}
	}
	if eventType == "PAYMENT_CONFIRMED" {
		_, hasReverses := event["reverses_operation_id"]
		if event["payment_status"] != "CONFIRMED" || event["confirmed_by_operation_id"] != opID || hasReverses {
			return nil, &Error{Status: http.StatusUnprocessableEntity, Message: "PAYMENT_CONFIRMED 状态或操作号不一致"}
		}
	} else {
		revID, _ := event["reverses_operation_id"].(string)
		if event["payment_status"] != "DISPUTED" || !uuidV4RE.MatchString(revID) || revID == opID {
			return nil, &Error{Status: http.StatusUnprocessableEntity, Message: "PAYMENT_DISPUTED 状态或撤销操作号不一致"}
		}
	}
	return &WebhookResult{Event: event, DeliveryID: deliveryID, Digest: digest}, nil
}

func marshalCompact(payload any) ([]byte, error) {
	if payload == nil {
		return nil, nil
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(payload); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

// Request 签名并发起 Native v2 请求。禁止自动跟随重定向并限制响应大小。
func (c *Client) Request(ctx context.Context, method, target string, payload any) (map[string]any, error) {
	body, err := marshalCompact(payload)
	if err != nil {
		return nil, err
	}
	headers, err := SignRequest(SignOptions{
		ClientID: c.ClientID, KeyID: c.KeyID, Secret: c.Secret,
		Method: method, Target: target, Body: body,
	})
	if err != nil {
		return nil, err
	}
	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Origin+target, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header = headers
	httpClient := c.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{
			Timeout: 10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, &Error{Status: http.StatusBadGateway, Message: fmt.Sprintf("请求 PerPay 失败: %v", err)}
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, MaxResponseBytes+1))
	if err != nil {
		return nil, &Error{Status: http.StatusBadGateway, Message: fmt.Sprintf("读取响应失败: %v", err)}
	}
	if len(raw) > MaxResponseBytes {
		return nil, &Error{Status: http.StatusBadGateway, Message: "PerPay 响应超过 256 KiB 上限"}
	}
	if !jsonContentTypeRE.MatchString(resp.Header.Get("Content-Type")) {
		return nil, &Error{
			Status:     http.StatusBadGateway,
			Message:    "PerPay 未返回 JSON，请检查地址或反向代理",
			RetryAfter: resp.Header.Get("Retry-After"),
			RequestID:  resp.Header.Get("X-Request-Id"),
		}
	}
	parsed, err := parseStrictJSONObject(raw, http.StatusBadGateway)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		data := parsed["data"]
		var items []any
		if slice, ok := data.([]any); ok {
			items = slice
		} else {
			items = []any{data}
		}
		for _, item := range items {
			m, ok := item.(map[string]any)
			if !ok || m["site_id"] != c.SiteID {
				return nil, &Error{Status: http.StatusBadGateway, Message: "响应中的 site_id 与配置不匹配"}
			}
		}
		return parsed, nil
	}
	errObj, _ := parsed["error"].(map[string]any)
	code, _ := errObj["code"].(string)
	msg, _ := errObj["message"].(string)
	hint, _ := errObj["hint"].(string)
	retryable, _ := errObj["retryable"].(bool)
	reqID, _ := parsed["request_id"].(string)
	if reqID == "" {
		reqID = resp.Header.Get("X-Request-Id")
	}
	if msg == "" {
		msg = fmt.Sprintf("PerPay 返回 HTTP %d", resp.StatusCode)
	}
	return nil, &Error{
		Status: resp.StatusCode, Message: msg, Code: code, Retryable: retryable,
		Hint: hint, RetryAfter: resp.Header.Get("Retry-After"), RequestID: reqID, RawBody: parsed,
	}
}

func orderPath(value string, byMerchantNo bool) (string, error) {
	if byMerchantNo {
		if !merchantNoRE.MatchString(value) {
			return "", errors.New("merchant_order_no 无效")
		}
		return "/api/v2/orders/by-merchant-no/" + value, nil
	}
	if !uuidV4RE.MatchString(value) {
		return "", errors.New("order_id 必须是 UUIDv4")
	}
	return "/api/v2/orders/" + value, nil
}

func encodeQuery(query url.Values) string {
	if len(query) == 0 {
		return ""
	}
	return "?" + query.Encode()
}

func (c *Client) Status(ctx context.Context) (map[string]any, error) {
	return c.Request(ctx, http.MethodGet, "/api/v2/system/status", nil)
}

func (c *Client) CreateOrder(ctx context.Context, payload map[string]any) (map[string]any, error) {
	return c.Request(ctx, http.MethodPost, "/api/v2/orders", payload)
}

func (c *Client) GetOrder(ctx context.Context, orderID string) (map[string]any, error) {
	p, err := orderPath(orderID, false)
	if err != nil {
		return nil, err
	}
	return c.Request(ctx, http.MethodGet, p, nil)
}

func (c *Client) GetByMerchantNo(ctx context.Context, merchantOrderNo string) (map[string]any, error) {
	p, err := orderPath(merchantOrderNo, true)
	if err != nil {
		return nil, err
	}
	return c.Request(ctx, http.MethodGet, p, nil)
}

func (c *Client) CloseOrder(ctx context.Context, orderID string) (map[string]any, error) {
	p, err := orderPath(orderID, false)
	if err != nil {
		return nil, err
	}
	return c.Request(ctx, http.MethodPost, p+"/actions/close", nil)
}

func (c *Client) CloseByMerchantNo(ctx context.Context, merchantOrderNo string) (map[string]any, error) {
	p, err := orderPath(merchantOrderNo, true)
	if err != nil {
		return nil, err
	}
	return c.Request(ctx, http.MethodPost, p+"/actions/close", nil)
}

func (c *Client) ListOrders(ctx context.Context, query url.Values) (map[string]any, error) {
	return c.Request(ctx, http.MethodGet, "/api/v2/orders"+encodeQuery(query), nil)
}

func (c *Client) ListEvents(ctx context.Context, query url.Values) (map[string]any, error) {
	return c.Request(ctx, http.MethodGet, "/api/v2/events"+encodeQuery(query), nil)
}

func (c *Client) GetEvent(ctx context.Context, eventID string) (map[string]any, error) {
	if !uuidV4RE.MatchString(eventID) {
		return nil, errors.New("event_id 必须是 UUIDv4")
	}
	return c.Request(ctx, http.MethodGet, "/api/v2/events/"+eventID, nil)
}
