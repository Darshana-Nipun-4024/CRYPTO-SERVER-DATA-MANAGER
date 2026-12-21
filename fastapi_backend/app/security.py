from __future__ import annotations

import hmac
from urllib.parse import urlparse

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .settings import settings

bearer = HTTPBearer(auto_error=False)


def token_is_valid(candidate: str | None, expected_token: str | None = None) -> bool:
    configured_token = settings.api_token if expected_token is None else expected_token
    if not configured_token:
        return settings.environment != "production"
    if not isinstance(candidate, str) or not candidate:
        return False
    return hmac.compare_digest(candidate, configured_token)


async def require_api_token(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> None:
    candidate = credentials.credentials if credentials else None
    runtime_config = getattr(request.app.state, "runtime_config", None)
    expected_token = runtime_config.api_token if runtime_config is not None else None
    if not token_is_valid(candidate, expected_token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid bearer token required",
            headers={"WWW-Authenticate": "Bearer"},
        )


def origin_is_allowed(origin: str | None, host: str | None) -> bool:
    if not origin:
        return True
    normalized = origin.rstrip("/")
    if settings.allowed_origins:
        return normalized in settings.allowed_origins
    if not host:
        return False
    parsed = urlparse(normalized)
    return parsed.netloc.lower() == host.lower() and parsed.scheme in {"http", "https"}
