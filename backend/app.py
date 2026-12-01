#!/usr/bin/env python3
"""PhoneBlock Console - control panel backend.

Serves the built React frontend and reverse-proxies every ``/pb/*`` request to
the local phoneblock-dongle engine (default ``127.0.0.1:8080``).  The engine
already provides the whole REST API (``/api/status``, ``/api/calls``,
``/api/recording?seq=N``, ``/api/config`` ...) and its own SPA; the console adds
a modern React UI on a separate port and forwards everything else untouched so
the native UI stays reachable under ``/pb/``.

Run with uvicorn, e.g.:

    uvicorn app:app --host 0.0.0.0 --port 8090
"""

from __future__ import annotations

import os

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

# --- Configuration ---------------------------------------------------------

# Where the phoneblock-dongle engine listens (internal, loopback).
PB_UPSTREAM = os.environ.get("PB_UPSTREAM", "http://127.0.0.1:8080").rstrip("/")
# Directory with the built frontend (dist/).  Resolved relative to this file:
#   <repo>/backend/app.py  ->  <repo>/frontend/dist
_HERE = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.environ.get(
    "PB_STATIC_DIR", os.path.normpath(os.path.join(_HERE, "..", "frontend", "dist"))
)

# Hop-by-hop / host headers that must not be forwarded verbatim.
_SKIP_REQ_HEADERS = {"host", "connection", "content-length", "transfer-encoding"}
_SKIP_RESP_HEADERS = {
    "connection",
    "keep-alive",
    "transfer-encoding",
    "content-length",
    "content-encoding",  # httpx already decodes; let it re-encode fresh
}

app = FastAPI(title="PhoneBlock Console", version="1.0.0")

# One long-lived async client for all proxied requests.
_client = httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=5.0))


@app.on_event("shutdown")
async def _close_client() -> None:
    await _client.aclose()


@app.get("/healthz")
async def healthz() -> JSONResponse:
    """Console liveness probe (does not touch the engine)."""
    return JSONResponse({"ok": True, "service": "phoneblock-console"})


@app.api_route("/pb/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"])
async def proxy(path: str, request: Request) -> Response:
    """Forward ``/pb/<path>`` to the phoneblock engine unchanged."""
    url = f"{PB_UPSTREAM}/{path}"
    if request.url.query:
        url = f"{url}?{request.url.query}"

    headers = {
        k: v for k, v in request.headers.items() if k.lower() not in _SKIP_REQ_HEADERS
    }
    body = await request.body()

    try:
        upstream = await _client.request(
            request.method,
            url,
            content=body,
            headers=headers,
        )
    except httpx.RequestError as exc:  # engine down / unreachable
        return JSONResponse(
            {
                "error": "upstream_unreachable",
                "upstream": PB_UPSTREAM,
                "detail": f"{type(exc).__name__}: {exc}",
            },
            status_code=502,
        )

    resp_headers = {
        k: v for k, v in upstream.headers.items() if k.lower() not in _SKIP_RESP_HEADERS
    }
    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        headers=resp_headers,
        media_type=upstream.headers.get("content-type"),
    )


# --- Static frontend (mounted last so /pb and /healthz win) ----------------

if os.path.isdir(STATIC_DIR):
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="frontend")
else:  # pragma: no cover - only during install before the build exists

    @app.get("/")
    async def _missing_build() -> JSONResponse:
        return JSONResponse(
            {
                "error": "frontend_not_built",
                "detail": f"No build at {STATIC_DIR}. Run 'npm run build' in frontend/.",
            },
            status_code=503,
        )