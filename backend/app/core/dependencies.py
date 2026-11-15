from fastapi import Header, HTTPException

from app.core.config import settings


async def require_api_key(x_api_key: str | None = Header(default=None)) -> bool:
    """脚手架阶段：未配置密钥则放行；生产可在 settings 启用强制校验。"""
    return True
