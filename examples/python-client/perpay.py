# SPDX-License-Identifier: MIT
"""PerPay Native v2 零依赖 Python 参考客户端与 Webhook 验签工具（Python 3.10+）。"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import json
import math
import re
import secrets
import time
from typing import Any, Mapping, Sequence
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest

UUID_V4_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)
SITE_OR_CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$")
MERCHANT_NO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
API_SECRET_RE = re.compile(r"^pp_api_[A-Za-z0-9_-]{43}$")
WEBHOOK_SECRET_RE = re.compile(r"^pp_wh_[A-Za-z0-9_-]{43}$")
NONCE_RE = re.compile(r"^[A-Za-z0-9._-]{16,64}$")
TARGET_RE = re.compile(r"^/api/v2/[!-~]+$")
BAD_TARGET_RE = re.compile(r"[#\\]|%(?![a-fA-F0-9]{2})")
TIMESTAMP_RE = re.compile(r"^[1-9][0-9]{0,11}$")
ATTEMPT_RE = re.compile(r"^[1-9][0-9]{0,8}$")
SIGNATURE_HEADER_RE = re.compile(r"^v2=[0-9a-f]{64}(?:, *v2=[0-9a-f]{64})?$")
JSON_CONTENT_TYPE_RE = re.compile(r"^application/json(?:;|$)", re.IGNORECASE)

MAX_RESPONSE_BYTES = 256 * 1024
MAX_WEBHOOK_BYTES = 128 * 1024
MAX_CLOCK_SKEW_SECONDS = 300
WEBHOOK_TEST_KEYS = frozenset(
    {"schema", "event_id", "event_type", "site_id", "occurred_at_ms"}
)


class PerPayError(Exception):
    """PerPay 客户端校验、网络或上游业务错误。"""

    def __init__(
        self,
        status: int,
        message: str,
        *,
        error_code: str | None = None,
        retryable: bool = False,
        hint: str | None = None,
        retry_after: str | None = None,
        request_id: str | None = None,
        raw_body: Any = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.error_code = error_code
        self.retryable = retryable
        self.hint = hint
        self.retry_after = retry_after
        self.request_id = request_id
        self.raw_body = raw_body


def _validate_id(value: str, name: str) -> str:
    if not isinstance(value, str) or not SITE_OR_CLIENT_ID_RE.fullmatch(value):
        raise ValueError(f"{name} 格式无效")
    return value


def _validate_key_id(value: str) -> str:
    if not isinstance(value, str) or not UUID_V4_RE.fullmatch(value):
        raise ValueError("key_id 必须是小写 UUIDv4")
    return value


def _validate_secret(value: str, kind: str) -> str:
    pattern = API_SECRET_RE if kind == "api" else WEBHOOK_SECRET_RE
    label = "PERPAY_API_SECRET" if kind == "api" else "PERPAY_WEBHOOK_SECRET"
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(f"{label} 必须包含完整前缀")
    return value


def normalize_origin(value: str) -> str:
    """校验 PerPay 服务来源：仅允许 HTTPS，本机回环地址可使用 HTTP。"""
    parsed = urlparse.urlsplit(value)
    if (
        not parsed.scheme
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
        or "?" in value
        or "#" in value
    ):
        raise ValueError("PERPAY_URL 只能填写不含路径、凭据或查询参数的来源地址")
    is_loopback = parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and is_loopback):
        raise ValueError("PERPAY_URL 必须使用 HTTPS（本机回环可使用 HTTP）")
    port = f":{parsed.port}" if parsed.port is not None else ""
    host = f"[{parsed.hostname}]" if ":" in parsed.hostname else parsed.hostname
    return f"{parsed.scheme}://{host}{port}"


def _parse_strict_json(raw: bytes, *, status: int = 400) -> Any:
    try:
        text = raw.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise PerPayError(status, "正文不是有效的 UTF-8") from exc

    def reject_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        obj: dict[str, Any] = {}
        for key, val in pairs:
            if key in obj:
                raise ValueError(f"重复的 JSON 键: {key}")
            obj[key] = val
        return obj

    def reject_constants(token: str) -> Any:
        raise ValueError(f"非法的 JSON 常量: {token}")

    try:
        return json.loads(
            text,
            object_pairs_hook=reject_duplicates,
            parse_constant=reject_constants,
        )
    except ValueError as exc:
        raise PerPayError(status, f"无效的 JSON 正文: {exc}") from exc


def _is_safe_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def sign_request(
    *,
    client_id: str,
    key_id: str,
    secret: str,
    method: str,
    target: str,
    body: bytes = b"",
    timestamp: int | str | None = None,
    nonce: str | None = None,
) -> dict[str, str]:
    """生成 PerPay Native v2 请求签名头；target 须保留最终发送的原始编码与查询顺序。"""
    _validate_id(client_id, "client_id")
    _validate_key_id(key_id)
    _validate_secret(secret, "api")
    if method not in ("GET", "POST"):
        raise ValueError("仅支持 GET 或 POST")
    if (
        not isinstance(target, str)
        or not TARGET_RE.fullmatch(target)
        or BAD_TARGET_RE.search(target)
    ):
        raise ValueError("target 必须是合法的 /api/v2/... 相对路径与查询串")
    if nonce is None:
        nonce = secrets.token_urlsafe(24)
    if not isinstance(nonce, str) or not NONCE_RE.fullmatch(nonce):
        raise ValueError("nonce 必须为 16-64 位 ASCII 字母、数字、点、下划线或短横线")
    ts = str(int(time.time())) if timestamp is None else str(timestamp)
    if not TIMESTAMP_RE.fullmatch(ts):
        raise ValueError("timestamp 必须是 Unix 秒整数")

    digest = hashlib.sha256(body).hexdigest()
    material = "\n".join(
        ["perpay:api:v2", client_id, key_id, ts, nonce, method, target, digest]
    )
    signature = "v2=" + hmac.new(
        secret.encode("utf-8"), material.encode("utf-8"), hashlib.sha256
    ).hexdigest()

    headers: dict[str, str] = {
        "x-perpay-client-id": client_id,
        "x-perpay-key-id": key_id,
        "x-perpay-timestamp": ts,
        "x-perpay-nonce": nonce,
        "x-perpay-signature": signature,
    }
    if body:
        headers["content-type"] = "application/json"
    return headers


def _get_single_header(
    headers: Mapping[str, str] | Sequence[tuple[str, str]],
    name: str,
) -> str | None:
    target = name.lower()
    values: list[str] = []
    if isinstance(headers, Mapping):
        for key, value in headers.items():
            if key.lower() == target:
                values.append(value)
    else:
        for key, value in headers:
            if key.lower() == target:
                values.append(value)
    if len(values) > 1:
        raise PerPayError(401, f"请求头 {name} 重复")
    return values[0] if values else None


def verify_webhook(
    *,
    headers: Mapping[str, str] | Sequence[tuple[str, str]],
    body: bytes,
    secret: str,
    site_id: str,
    now_seconds: float | None = None,
) -> dict[str, Any]:
    """校验 Webhook v2 原始字节签名（支持双签宽限期）、时钟偏差与事件归属。"""
    _validate_id(site_id, "site_id")
    _validate_secret(secret, "webhook")
    if len(body) > MAX_WEBHOOK_BYTES:
        raise PerPayError(413, "通知正文超过 128 KiB 上限")

    header_site = _get_single_header(headers, "x-perpay-webhook-site-id")
    timestamp = _get_single_header(headers, "x-perpay-webhook-timestamp")
    delivery_id = _get_single_header(headers, "x-perpay-webhook-delivery-id")
    event_id = _get_single_header(headers, "x-perpay-webhook-event-id")
    attempt = _get_single_header(headers, "x-perpay-webhook-attempt")
    signature = _get_single_header(headers, "x-perpay-webhook-signature")

    if (
        header_site != site_id
        or not delivery_id
        or not UUID_V4_RE.fullmatch(delivery_id)
        or not event_id
        or not UUID_V4_RE.fullmatch(event_id)
        or not timestamp
        or not TIMESTAMP_RE.fullmatch(timestamp)
        or not attempt
        or not ATTEMPT_RE.fullmatch(attempt)
        or not signature
        or not SIGNATURE_HEADER_RE.fullmatch(signature)
    ):
        raise PerPayError(401, "通知头部缺失、重复或格式无效")

    digest = hashlib.sha256(body).hexdigest()
    material = "\n".join(
        [
            "perpay:webhook:v2",
            site_id,
            timestamp,
            delivery_id,
            event_id,
            attempt,
            digest,
        ]
    )
    expected = "v2=" + hmac.new(
        secret.encode("utf-8"), material.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    candidates = [item.strip() for item in signature.split(",")]
    if not any(hmac.compare_digest(expected, candidate) for candidate in candidates):
        raise PerPayError(401, "通知签名不正确")

    current_sec = math.floor(time.time() if now_seconds is None else now_seconds)
    if abs(current_sec - int(timestamp)) > MAX_CLOCK_SKEW_SECONDS:
        raise PerPayError(503, "通知时间偏差超过 300 秒")

    event = _parse_strict_json(body, status=400)
    if not isinstance(event, dict):
        raise PerPayError(422, "通知正文必须是 JSON 对象")
    if (
        event.get("schema") != "perpay:event:v2"
        or event.get("site_id") != site_id
        or event.get("event_id") != event_id
        or not _is_safe_int(event.get("occurred_at_ms"))
        or not isinstance(event.get("event_type"), str)
        or not event["event_type"]
    ):
        raise PerPayError(422, "通知格式、网站或事件编号与请求头不匹配")

    event_type = event["event_type"]
    if event_type == "WEBHOOK_TEST":
        if not set(event.keys()).issubset(WEBHOOK_TEST_KEYS):
            raise PerPayError(422, "测试通知不能包含订单字段")
        return {
            "event": event,
            "delivery_id": delivery_id,
            "digest": digest,
            "test": True,
            "ignored_future_event": False,
        }

    if event_type not in ("PAYMENT_CONFIRMED", "PAYMENT_DISPUTED"):
        return {
            "event": event,
            "delivery_id": delivery_id,
            "digest": digest,
            "test": False,
            "ignored_future_event": True,
        }

    op_id = event.get("financial_operation_id")
    if not isinstance(op_id, str) or not UUID_V4_RE.fullmatch(op_id):
        raise PerPayError(422, "缺少有效的 financial_operation_id")
    if event_type == "PAYMENT_CONFIRMED":
        if (
            event.get("payment_status") != "CONFIRMED"
            or event.get("confirmed_by_operation_id") != op_id
            or "reverses_operation_id" in event
        ):
            raise PerPayError(422, "PAYMENT_CONFIRMED 状态或操作号不一致")
    else:
        reverses_id = event.get("reverses_operation_id")
        if (
            event.get("payment_status") != "DISPUTED"
            or not isinstance(reverses_id, str)
            or not UUID_V4_RE.fullmatch(reverses_id)
            or reverses_id == op_id
        ):
            raise PerPayError(422, "PAYMENT_DISPUTED 状态或撤销操作号不一致")

    return {
        "event": event,
        "delivery_id": delivery_id,
        "digest": digest,
        "test": False,
        "ignored_future_event": False,
    }


class _NoRedirectHandler(urlrequest.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


def _encode_query(params: Mapping[str, Any] | None) -> str:
    if not params:
        return ""
    filtered = {k: str(v) for k, v in params.items() if v is not None}
    if not filtered:
        return ""
    return "?" + urlparse.urlencode(filtered, quote_via=urlparse.quote)


def _order_path(value: str, *, by_merchant_no: bool = False) -> str:
    pattern = MERCHANT_NO_RE if by_merchant_no else UUID_V4_RE
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError("订单标识无效")
    prefix = "/api/v2/orders/by-merchant-no/" if by_merchant_no else "/api/v2/orders/"
    return prefix + value


@dataclass(frozen=True)
class PerPayClient:
    """PerPay Native v2 HTTP 客户端（禁用自动重定向、限制响应大小）。"""

    url: str
    site_id: str
    client_id: str
    key_id: str
    secret: str
    timeout: float = 10.0

    def __post_init__(self) -> None:
        object.__setattr__(self, "origin", normalize_origin(self.url))
        _validate_id(self.site_id, "site_id")
        _validate_id(self.client_id, "client_id")
        _validate_key_id(self.key_id)
        _validate_secret(self.secret, "api")

    def request(
        self,
        method: str,
        target: str,
        payload: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        body = (
            b""
            if payload is None
            else json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        )
        headers = sign_request(
            client_id=self.client_id,
            key_id=self.key_id,
            secret=self.secret,
            method=method,
            target=target,
            body=body,
        )
        req = urlrequest.Request(
            self.origin + target,
            data=body if body else None,
            headers=headers,
            method=method,
        )
        opener = urlrequest.build_opener(_NoRedirectHandler())
        try:
            with opener.open(req, timeout=self.timeout) as resp:
                status = resp.status
                resp_headers = resp.headers
                raw = resp.read(MAX_RESPONSE_BYTES + 1)
        except urlerror.HTTPError as exc:
            try:
                status = exc.code
                resp_headers = exc.headers
                raw = exc.read(MAX_RESPONSE_BYTES + 1)
            finally:
                exc.close()
        except (urlerror.URLError, TimeoutError, OSError) as exc:
            raise PerPayError(502, f"请求 PerPay 失败: {exc}") from exc

        if len(raw) > MAX_RESPONSE_BYTES:
            raise PerPayError(502, "PerPay 响应超过 256 KiB 上限")
        content_type = resp_headers.get("Content-Type", "")
        if not JSON_CONTENT_TYPE_RE.match(content_type):
            raise PerPayError(
                502,
                "PerPay 未返回 JSON，请检查地址或反向代理",
                retry_after=resp_headers.get("Retry-After"),
                request_id=resp_headers.get("X-Request-Id"),
            )
        parsed = _parse_strict_json(raw, status=502)
        if not isinstance(parsed, dict):
            raise PerPayError(502, "PerPay 响应顶层必须是 JSON 对象")

        if 200 <= status < 300:
            data = parsed.get("data")
            items = data if isinstance(data, list) else [data]
            for item in items:
                if not isinstance(item, dict) or item.get("site_id") != self.site_id:
                    raise PerPayError(502, "响应中的 site_id 与配置不匹配")
            return parsed

        err = parsed.get("error") if isinstance(parsed.get("error"), dict) else {}
        raise PerPayError(
            status,
            str(err.get("message") or f"PerPay 返回 HTTP {status}"),
            error_code=err.get("code") if isinstance(err.get("code"), str) else None,
            retryable=err.get("retryable") is True,
            hint=err.get("hint") if isinstance(err.get("hint"), str) else None,
            retry_after=resp_headers.get("Retry-After"),
            request_id=(
                parsed.get("request_id")
                if isinstance(parsed.get("request_id"), str)
                else resp_headers.get("X-Request-Id")
            ),
            raw_body=parsed,
        )

    def status(self) -> dict[str, Any]:
        return self.request("GET", "/api/v2/system/status")

    def create_order(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        return self.request("POST", "/api/v2/orders", payload)

    def get_order(self, order_id: str) -> dict[str, Any]:
        return self.request("GET", _order_path(order_id))

    def get_by_merchant_no(self, merchant_order_no: str) -> dict[str, Any]:
        return self.request("GET", _order_path(merchant_order_no, by_merchant_no=True))

    def close_order(self, order_id: str) -> dict[str, Any]:
        return self.request("POST", _order_path(order_id) + "/actions/close")

    def close_by_merchant_no(self, merchant_order_no: str) -> dict[str, Any]:
        return self.request(
            "POST", _order_path(merchant_order_no, by_merchant_no=True) + "/actions/close"
        )

    def list_orders(self, query: Mapping[str, Any] | None = None) -> dict[str, Any]:
        return self.request("GET", "/api/v2/orders" + _encode_query(query))

    def list_events(self, query: Mapping[str, Any] | None = None) -> dict[str, Any]:
        return self.request("GET", "/api/v2/events" + _encode_query(query))

    def get_event(self, event_id: str) -> dict[str, Any]:
        if not isinstance(event_id, str) or not UUID_V4_RE.fullmatch(event_id):
            raise ValueError("event_id 必须是 UUIDv4")
        return self.request("GET", "/api/v2/events/" + event_id)
