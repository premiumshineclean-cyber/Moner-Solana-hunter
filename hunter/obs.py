"""Observability and request hygiene: JSON logs with a request id, security headers, write rate limit."""

from __future__ import annotations

import contextvars
import json
import logging
import time
import uuid
from collections import deque
from typing import Any

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from .net import redact

request_id: contextvars.ContextVar[str] = contextvars.ContextVar(
    "request_id", default="-"
)

_STD_ATTRS = set(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {
    "message",
    "asctime",
}


class JsonFormatter(logging.Formatter):
    """One JSON object per line, with any `extra=` fields; credentials are redacted."""

    def format(self, record: logging.LogRecord) -> str:
        out: dict[str, Any] = {
            "ts": round(record.created, 3),
            "level": record.levelname,
            "logger": record.name,
            "msg": redact(record.getMessage()),
            "request_id": request_id.get(),
        }
        for k, v in vars(record).items():
            if k not in _STD_ATTRS and not k.startswith("_"):
                out[k] = v
        if record.exc_info:
            out["exc"] = redact(self.formatException(record.exc_info))
        return json.dumps(out, ensure_ascii=False, default=str)


class TextFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        return redact(super().format(record))


def setup_logging(level: str, fmt: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(
        JsonFormatter()
        if fmt == "json"
        else TextFormatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    )
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level.upper())
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)


SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "img-src 'self' https: data:; connect-src 'self'; font-src 'self' https://fonts.gstatic.com; "
        "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    ),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}


class RequestContext(BaseHTTPMiddleware):
    """Request id in/out, security headers, access log, and per-IP limit on state-changing calls."""

    def __init__(self, app: Any, writes_per_min: int) -> None:
        super().__init__(app)
        self.writes_per_min = max(1, writes_per_min)
        self._hits: dict[str, deque[float]] = {}
        self.requests = 0
        self.errors = 0
        self.limited = 0

    def _client_ip(self, request: Request) -> str:
        # uvicorn --proxy-headers already resolves X-Forwarded-For from Railway's proxy.
        return request.client.host if request.client else "unknown"

    def _allow_write(self, ip: str) -> bool:
        now = time.monotonic()
        hits = self._hits.setdefault(ip, deque())
        while hits and now - hits[0] > 60:
            hits.popleft()
        if len(hits) >= self.writes_per_min:
            return False
        hits.append(now)
        if len(self._hits) > 10_000:  # bound memory under a flood of distinct addresses
            for k in [k for k, v in self._hits.items() if not v][:5000]:
                self._hits.pop(k, None)
        return True

    async def dispatch(
        self, request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        rid = (request.headers.get("x-request-id") or "")[:64] or uuid.uuid4().hex[:16]
        token = request_id.set(rid)
        started = time.perf_counter()
        self.requests += 1
        try:
            if request.method in {
                "POST",
                "PUT",
                "PATCH",
                "DELETE",
            } and not self._allow_write(self._client_ip(request)):
                self.limited += 1
                response: Response = JSONResponse(
                    {"detail": "Too many write requests; try again in a minute."},
                    status_code=429,
                    headers={"Retry-After": "60"},
                )
            else:
                response = await call_next(request)
        except Exception:
            self.errors += 1
            raise
        finally:
            request_id.reset(token)
        if response.status_code >= 500:
            self.errors += 1
        response.headers["X-Request-ID"] = rid
        for k, v in SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        if request.url.path.startswith("/api/") and request.url.path not in (
            "/api/health",
        ):
            logging.getLogger("hunter.http").info(
                "%s %s %d",
                request.method,
                request.url.path,
                response.status_code,
                extra={
                    "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                    "rid": rid,
                },
            )
        return response
