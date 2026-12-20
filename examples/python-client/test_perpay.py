# SPDX-License-Identifier: MIT
from __future__ import annotations

import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import threading
import unittest

from perpay import PerPayClient, PerPayError, sign_request, verify_webhook

VECTORS_PATH = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "development"
    / "native-v2"
    / "signature-vectors.json"
)
FIXTURE = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))
SITE = FIXTURE["site"]


class SignatureVectorsTest(unittest.TestCase):
    def test_all_api_vectors_match_byte_for_byte(self) -> None:
        api_vectors = [v for v in FIXTURE["vectors"] if v["kind"] == "api"]
        self.assertGreater(len(api_vectors), 0)
        for vector in api_vectors:
            with self.subTest(label=vector["label"]):
                body = vector["body"].encode("utf-8")
                self.assertEqual(hashlib.sha256(body).hexdigest(), vector["sha256"])
                expected = vector["headers"]
                signed = sign_request(
                    client_id=expected["x-perpay-client-id"],
                    key_id=expected["x-perpay-key-id"],
                    secret=SITE["api"],
                    method=vector["method"],
                    target=vector["target"],
                    body=body,
                    timestamp=expected["x-perpay-timestamp"],
                    nonce=expected["x-perpay-nonce"],
                )
                self.assertEqual(signed, expected)

    def test_all_webhook_vectors_verify_including_dual_signature_grace(self) -> None:
        wh_vectors = [v for v in FIXTURE["vectors"] if v["kind"] == "webhook"]
        self.assertGreater(len(wh_vectors), 0)
        for vector in wh_vectors:
            with self.subTest(label=vector["label"]):
                body = vector["body"].encode("utf-8")
                self.assertEqual(hashlib.sha256(body).hexdigest(), vector["sha256"])
                ts = int(vector["headers"]["x-perpay-webhook-timestamp"])
                res_active = verify_webhook(
                    headers=vector["headers"],
                    body=body,
                    secret=SITE["wh"],
                    site_id=SITE["site_id"],
                    now_seconds=ts,
                )
                self.assertEqual(res_active["digest"], vector["sha256"])
                if "," in vector["headers"]["x-perpay-webhook-signature"]:
                    res_prev = verify_webhook(
                        headers=vector["headers"],
                        body=body,
                        secret=SITE["previous"],
                        site_id=SITE["site_id"],
                        now_seconds=ts,
                    )
                    self.assertEqual(res_prev["event"]["event_id"], res_active["event"]["event_id"])
                if vector["label"] == "test":
                    self.assertTrue(res_active["test"])

    def test_webhook_rejects_tampering_duplicates_skew_and_wrong_site(self) -> None:
        paid = next(v for v in FIXTURE["vectors"] if v["label"] == "paid")
        body = paid["body"].encode("utf-8")
        ts = int(paid["headers"]["x-perpay-webhook-timestamp"])

        # 篡改原始字节
        with self.assertRaises(PerPayError) as ctx:
            verify_webhook(
                headers=paid["headers"],
                body=body + b" ",
                secret=SITE["wh"],
                site_id=SITE["site_id"],
                now_seconds=ts,
            )
        self.assertEqual(ctx.exception.status, 401)

        # 重复签名头
        dup_headers = list(paid["headers"].items()) + [
            ("X-PerPay-Webhook-Signature", paid["headers"]["x-perpay-webhook-signature"])
        ]
        with self.assertRaises(PerPayError) as ctx:
            verify_webhook(
                headers=dup_headers,
                body=body,
                secret=SITE["wh"],
                site_id=SITE["site_id"],
                now_seconds=ts,
            )
        self.assertEqual(ctx.exception.status, 401)

        # 时钟边界：恰好 300 秒放行，301 秒返回 503
        verify_webhook(
            headers=paid["headers"],
            body=body,
            secret=SITE["wh"],
            site_id=SITE["site_id"],
            now_seconds=ts + 300,
        )
        with self.assertRaises(PerPayError) as ctx:
            verify_webhook(
                headers=paid["headers"],
                body=body,
                secret=SITE["wh"],
                site_id=SITE["site_id"],
                now_seconds=ts + 301,
            )
        self.assertEqual(ctx.exception.status, 503)

        # 错误 site_id
        with self.assertRaises(PerPayError) as ctx:
            verify_webhook(
                headers=paid["headers"],
                body=body,
                secret=SITE["wh"],
                site_id="other_site",
                now_seconds=ts,
            )
        self.assertEqual(ctx.exception.status, 401)

    def test_duplicate_json_key_rejected_after_valid_signature(self) -> None:
        base = next(v for v in FIXTURE["vectors"] if v["label"] == "test")
        body = (
            b'{"schema":"perpay:event:v2","event_type":"WEBHOOK_TEST",'
            b'"site_id":"site_demo","event_id":"0e1c5b30-c44e-49fe-87af-000000000399",'
            b'"event_id":"0e1c5b30-c44e-49fe-87af-000000000399","occurred_at_ms":1794394300000}'
        )
        digest = hashlib.sha256(body).hexdigest()
        import hmac as _hmac

        h = dict(base["headers"])
        material = "\n".join(
            [
                "perpay:webhook:v2",
                h["x-perpay-webhook-site-id"],
                h["x-perpay-webhook-timestamp"],
                h["x-perpay-webhook-delivery-id"],
                h["x-perpay-webhook-event-id"],
                h["x-perpay-webhook-attempt"],
                digest,
            ]
        )
        h["x-perpay-webhook-signature"] = "v2=" + _hmac.new(
            SITE["wh"].encode("utf-8"), material.encode("utf-8"), hashlib.sha256
        ).hexdigest()
        with self.assertRaises(PerPayError) as ctx:
            verify_webhook(
                headers=h,
                body=body,
                secret=SITE["wh"],
                site_id=SITE["site_id"],
                now_seconds=int(h["x-perpay-webhook-timestamp"]),
            )
        self.assertEqual(ctx.exception.status, 400)


class ClientLoopbackTest(unittest.TestCase):
    def test_all_nine_operations_errors_and_no_redirect(self) -> None:
        seen: list[tuple[str, str]] = []
        order_id = "0e1c5b30-c44e-49fe-87af-000000000001"
        event_id = "0e1c5b30-c44e-49fe-87af-000000000301"

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def _send(self, status: int, payload: dict[str, object], extra: dict[str, str] | None = None) -> None:
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                if extra:
                    for k, v in extra.items():
                        self.send_header(k, v)
                self.end_headers()
                self.wfile.write(raw)

            def _handle(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length else b""
                seen.append((self.command, self.path))
                expected = sign_request(
                    client_id=self.headers["x-perpay-client-id"],
                    key_id=self.headers["x-perpay-key-id"],
                    secret=SITE["api"],
                    method=self.command,
                    target=self.path,
                    body=body,
                    timestamp=self.headers["x-perpay-timestamp"],
                    nonce=self.headers["x-perpay-nonce"],
                )
                if self.headers["x-perpay-signature"] != expected["x-perpay-signature"]:
                    self._send(401, {"error": {"code": "api_authentication_failed", "retryable": False}})
                    return
                if self.path == "/api/v2/system/status":
                    self._send(200, {"data": {"site_id": SITE["site_id"], "status": "ready"}})
                elif self.path == "/api/v2/orders" and self.command == "POST":
                    self._send(201, {"data": {"site_id": SITE["site_id"], "order_id": order_id}})
                elif self.path.startswith("/api/v2/orders?"):
                    self._send(200, {"data": [{"site_id": SITE["site_id"], "order_id": order_id}], "page": {"has_more": False, "next_cursor": None}})
                elif self.path == f"/api/v2/orders/{order_id}":
                    self._send(200, {"data": {"site_id": SITE["site_id"], "order_id": order_id}})
                elif self.path == "/api/v2/orders/by-merchant-no/SHOP.801-001":
                    self._send(200, {"data": {"site_id": SITE["site_id"], "merchant_order_no": "SHOP.801-001"}})
                elif self.path.endswith("/actions/close"):
                    self._send(409, {"request_id": "req-1", "error": {"code": "order_close_not_allowed", "message": "已收款", "retryable": False, "hint": "先查单"}})
                elif self.path.startswith("/api/v2/events?"):
                    self._send(200, {"data": [], "page": {"has_more": False, "next_cursor": "cur-1"}})
                elif self.path == f"/api/v2/events/{event_id}":
                    self._send(200, {"data": {"site_id": SITE["site_id"], "event_id": event_id}})
                elif self.path == "/api/v2/orders/0e1c5b30-c44e-49fe-87af-000000000099":
                    self.send_response(302)
                    self.send_header("Location", "http://127.0.0.1:1/never")
                    self.end_headers()
                else:
                    self._send(404, {"error": {"code": "not_found", "retryable": False}})

            do_GET = _handle
            do_POST = _handle

        server = HTTPServer(("127.0.0.1", 0), Handler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            client = PerPayClient(
                url=f"http://127.0.0.1:{port}",
                site_id=SITE["site_id"],
                client_id=SITE["client_id"],
                key_id=SITE["key_id"],
                secret=SITE["api"],
            )
            self.assertEqual(client.status()["data"]["status"], "ready")
            self.assertEqual(client.create_order({"merchant_order_no": "SHOP.801-001", "idempotency_key": "k1", "amount_cents": 8000, "product_name": "测试 ☕"})["data"]["order_id"], order_id)
            self.assertEqual(client.get_order(order_id)["data"]["order_id"], order_id)
            self.assertEqual(client.get_by_merchant_no("SHOP.801-001")["data"]["merchant_order_no"], "SHOP.801-001")
            self.assertEqual(len(client.list_orders({"limit": 2, "payment_status": "CONFIRMED"})["data"]), 1)
            self.assertEqual(client.list_events({"start": "now"})["data"], [])
            self.assertEqual(client.get_event(event_id)["data"]["event_id"], event_id)
            for fn in (lambda: client.close_order(order_id), lambda: client.close_by_merchant_no("SHOP.801-001")):
                with self.assertRaises(PerPayError) as ctx:
                    fn()
                self.assertEqual(ctx.exception.status, 409)
                self.assertEqual(ctx.exception.error_code, "order_close_not_allowed")
                self.assertFalse(ctx.exception.retryable)
                self.assertEqual(ctx.exception.request_id, "req-1")
            with self.assertRaises(PerPayError) as ctx:
                client.get_order("0e1c5b30-c44e-49fe-87af-000000000099")
            self.assertEqual(ctx.exception.status, 502)
            self.assertEqual(len(seen), 10)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
