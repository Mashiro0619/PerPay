// SPDX-License-Identifier: MIT
package perpay

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type vectorFixture struct {
	Site struct {
		SiteID   string `json:"site_id"`
		ClientID string `json:"client_id"`
		KeyID    string `json:"key_id"`
		API      string `json:"api"`
		WH       string `json:"wh"`
		Previous string `json:"previous"`
	} `json:"site"`
	Vectors []struct {
		Label   string            `json:"label"`
		Kind    string            `json:"kind"`
		Method  string            `json:"method"`
		Target  string            `json:"target"`
		Headers map[string]string `json:"headers"`
		Body    string            `json:"body"`
		SHA256  string            `json:"sha256"`
	} `json:"vectors"`
}

func loadFixture(t *testing.T) vectorFixture {
	t.Helper()
	path := filepath.Join("..", "..", "docs", "development", "native-v2", "signature-vectors.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read vectors: %v", err)
	}
	var f vectorFixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("unmarshal vectors: %v", err)
	}
	return f
}

func toHeader(m map[string]string) http.Header {
	h := http.Header{}
	for k, v := range m {
		h.Set(k, v)
	}
	return h
}

func TestAllAPIVectors(t *testing.T) {
	f := loadFixture(t)
	count := 0
	for _, v := range f.Vectors {
		if v.Kind != "api" {
			continue
		}
		count++
		t.Run(v.Label, func(t *testing.T) {
			body := []byte(v.Body)
			if got := sha256Hex(body); got != v.SHA256 {
				t.Fatalf("sha256 mismatch: got %s want %s", got, v.SHA256)
			}
			got, err := SignRequest(SignOptions{
				ClientID:  v.Headers["x-perpay-client-id"],
				KeyID:     v.Headers["x-perpay-key-id"],
				Secret:    f.Site.API,
				Method:    v.Method,
				Target:    v.Target,
				Body:      body,
				Timestamp: v.Headers["x-perpay-timestamp"],
				Nonce:     v.Headers["x-perpay-nonce"],
			})
			if err != nil {
				t.Fatalf("SignRequest failed: %v", err)
			}
			for k, want := range v.Headers {
				if g := got.Get(k); g != want {
					t.Fatalf("header %s mismatch: got %q want %q", k, g, want)
				}
			}
		})
	}
	if count == 0 {
		t.Fatal("no api vectors loaded")
	}
}

func TestAllWebhookVectorsAndGrace(t *testing.T) {
	f := loadFixture(t)
	count := 0
	for _, v := range f.Vectors {
		if v.Kind != "webhook" {
			continue
		}
		count++
		t.Run(v.Label, func(t *testing.T) {
			body := []byte(v.Body)
			ts, _ := strconv.ParseInt(v.Headers["x-perpay-webhook-timestamp"], 10, 64)
			now := time.Unix(ts, 0)
			res, err := VerifyWebhook(toHeader(v.Headers), body, f.Site.WH, f.Site.SiteID, now)
			if err != nil {
				t.Fatalf("VerifyWebhook(active) failed: %v", err)
			}
			if res.Digest != v.SHA256 {
				t.Fatalf("digest mismatch: got %s want %s", res.Digest, v.SHA256)
			}
			if strings.Contains(v.Headers["x-perpay-webhook-signature"], ",") {
				prevRes, err := VerifyWebhook(toHeader(v.Headers), body, f.Site.Previous, f.Site.SiteID, now)
				if err != nil {
					t.Fatalf("VerifyWebhook(previous) failed: %v", err)
				}
				if prevRes.Event["event_id"] != res.Event["event_id"] {
					t.Fatal("event_id mismatch under grace key")
				}
			}
			if v.Label == "test" && !res.Test {
				t.Fatal("expected test webhook flag")
			}
		})
	}
	if count == 0 {
		t.Fatal("no webhook vectors loaded")
	}
}

func TestWebhookRejections(t *testing.T) {
	f := loadFixture(t)
	paid := f.Vectors[0]
	for _, v := range f.Vectors {
		if v.Label == "paid" {
			paid = v
			break
		}
	}
	body := []byte(paid.Body)
	ts, _ := strconv.ParseInt(paid.Headers["x-perpay-webhook-timestamp"], 10, 64)

	var perr *Error
	if _, err := VerifyWebhook(toHeader(paid.Headers), append(body, ' '), f.Site.WH, f.Site.SiteID, time.Unix(ts, 0)); !errors.As(err, &perr) || perr.Status != 401 {
		t.Fatalf("expected 401 for tampered body, got %v", err)
	}
	dup := toHeader(paid.Headers)
	dup.Add("X-PerPay-Webhook-Signature", paid.Headers["x-perpay-webhook-signature"])
	if _, err := VerifyWebhook(dup, body, f.Site.WH, f.Site.SiteID, time.Unix(ts, 0)); !errors.As(err, &perr) || perr.Status != 401 {
		t.Fatalf("expected 401 for duplicate header, got %v", err)
	}
	if _, err := VerifyWebhook(toHeader(paid.Headers), body, f.Site.WH, f.Site.SiteID, time.Unix(ts+300, 0)); err != nil {
		t.Fatalf("expected skew=300 allowed, got %v", err)
	}
	if _, err := VerifyWebhook(toHeader(paid.Headers), body, f.Site.WH, f.Site.SiteID, time.Unix(ts+301, 0)); !errors.As(err, &perr) || perr.Status != 503 {
		t.Fatalf("expected 503 for skew=301, got %v", err)
	}
	if _, err := VerifyWebhook(toHeader(paid.Headers), body, f.Site.WH, "other_site", time.Unix(ts, 0)); !errors.As(err, &perr) || perr.Status != 401 {
		t.Fatalf("expected 401 for wrong site, got %v", err)
	}

	dupJSON := []byte(`{"schema":"perpay:event:v2","event_type":"WEBHOOK_TEST","site_id":"site_demo","event_id":"0e1c5b30-c44e-49fe-87af-000000000399","event_id":"0e1c5b30-c44e-49fe-87af-000000000399","occurred_at_ms":1794394300000}`)
	digest := sha256Hex(dupJSON)
	testVec := paid
	for _, v := range f.Vectors {
		if v.Label == "test" {
			testVec = v
			break
		}
	}
	h := toHeader(testVec.Headers)
	mac := hmac.New(sha256.New, []byte(f.Site.WH))
	mac.Write([]byte(strings.Join([]string{
		"perpay:webhook:v2", h.Get("X-PerPay-Webhook-Site-Id"), h.Get("X-PerPay-Webhook-Timestamp"),
		h.Get("X-PerPay-Webhook-Delivery-Id"), h.Get("X-PerPay-Webhook-Event-Id"), h.Get("X-PerPay-Webhook-Attempt"), digest,
	}, "\n")))
	h.Set("X-PerPay-Webhook-Signature", "v2="+hex.EncodeToString(mac.Sum(nil)))
	t2, _ := strconv.ParseInt(h.Get("X-PerPay-Webhook-Timestamp"), 10, 64)
	if _, err := VerifyWebhook(h, dupJSON, f.Site.WH, f.Site.SiteID, time.Unix(t2, 0)); !errors.As(err, &perr) || perr.Status != 400 {
		t.Fatalf("expected 400 for duplicate JSON key, got %v", err)
	}
}

func TestClientAllNineOperations(t *testing.T) {
	f := loadFixture(t)
	orderID := "0e1c5b30-c44e-49fe-87af-000000000001"
	eventID := "0e1c5b30-c44e-49fe-87af-000000000301"
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		body, _ := io.ReadAll(r.Body)
		expected, err := SignRequest(SignOptions{
			ClientID:  r.Header.Get("X-PerPay-Client-Id"),
			KeyID:     r.Header.Get("X-PerPay-Key-Id"),
			Secret:    f.Site.API,
			Method:    r.Method,
			Target:    r.URL.RequestURI(),
			Body:      body,
			Timestamp: r.Header.Get("X-PerPay-Timestamp"),
			Nonce:     r.Header.Get("X-PerPay-Nonce"),
		})
		if err != nil || expected.Get("X-PerPay-Signature") != r.Header.Get("X-PerPay-Signature") {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":{"code":"api_authentication_failed","retryable":false}}`))
			return
		}
		if r.URL.Path == "/api/v2/orders/0e1c5b30-c44e-49fe-87af-000000000099" {
			w.Header().Set("Location", "http://127.0.0.1:1/never")
			w.WriteHeader(302)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/v2/system/status":
			_, _ = w.Write([]byte(`{"data":{"site_id":"site_demo","status":"ready"}}`))
		case r.URL.Path == "/api/v2/orders" && r.Method == http.MethodPost:
			w.WriteHeader(201)
			_, _ = w.Write([]byte(`{"data":{"site_id":"site_demo","order_id":"` + orderID + `"}}`))
		case r.URL.Path == "/api/v2/orders" && r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`{"data":[{"site_id":"site_demo","order_id":"` + orderID + `"}],"page":{"has_more":false,"next_cursor":null}}`))
		case r.URL.Path == "/api/v2/orders/"+orderID:
			_, _ = w.Write([]byte(`{"data":{"site_id":"site_demo","order_id":"` + orderID + `"}}`))
		case r.URL.Path == "/api/v2/orders/by-merchant-no/SHOP.801-001":
			_, _ = w.Write([]byte(`{"data":{"site_id":"site_demo","merchant_order_no":"SHOP.801-001"}}`))
		case strings.HasSuffix(r.URL.Path, "/actions/close"):
			w.WriteHeader(409)
			_, _ = w.Write([]byte(`{"request_id":"req-1","error":{"code":"order_close_not_allowed","message":"已收款","retryable":false,"hint":"先查单"}}`))
		case r.URL.Path == "/api/v2/events":
			_, _ = w.Write([]byte(`{"data":[],"page":{"has_more":false,"next_cursor":"cur-1"}}`))
		case r.URL.Path == "/api/v2/events/"+eventID:
			_, _ = w.Write([]byte(`{"data":{"site_id":"site_demo","event_id":"` + eventID + `"}}`))
		default:
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"error":{"code":"not_found"}}`))
		}
	}))
	defer srv.Close()

	client, err := NewClient(srv.URL, f.Site.SiteID, f.Site.ClientID, f.Site.KeyID, f.Site.API)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	ctx := context.Background()
	if _, err := client.Status(ctx); err != nil {
		t.Fatalf("Status: %v", err)
	}
	if _, err := client.CreateOrder(ctx, map[string]any{"merchant_order_no": "SHOP.801-001", "idempotency_key": "k1", "amount_cents": 8000, "product_name": "测试 ☕ / A&B"}); err != nil {
		t.Fatalf("CreateOrder: %v", err)
	}
	if _, err := client.GetOrder(ctx, orderID); err != nil {
		t.Fatalf("GetOrder: %v", err)
	}
	if _, err := client.GetByMerchantNo(ctx, "SHOP.801-001"); err != nil {
		t.Fatalf("GetByMerchantNo: %v", err)
	}
	if _, err := client.ListOrders(ctx, url.Values{"limit": {"2"}, "payment_status": {"CONFIRMED"}}); err != nil {
		t.Fatalf("ListOrders: %v", err)
	}
	if _, err := client.ListEvents(ctx, url.Values{"start": {"now"}}); err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if _, err := client.GetEvent(ctx, eventID); err != nil {
		t.Fatalf("GetEvent: %v", err)
	}
	var perr *Error
	if _, err := client.CloseOrder(ctx, orderID); !errors.As(err, &perr) || perr.Status != 409 || perr.Code != "order_close_not_allowed" {
		t.Fatalf("CloseOrder expected 409, got %v", err)
	}
	if _, err := client.CloseByMerchantNo(ctx, "SHOP.801-001"); !errors.As(err, &perr) || perr.Status != 409 {
		t.Fatalf("CloseByMerchantNo expected 409, got %v", err)
	}
	if _, err := client.GetOrder(ctx, "0e1c5b30-c44e-49fe-87af-000000000099"); !errors.As(err, &perr) || perr.Status != 502 {
		t.Fatalf("expected 502 on redirect, got %v", err)
	}
	if calls != 10 {
		t.Fatalf("expected 10 calls, got %d", calls)
	}
}
