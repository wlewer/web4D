"""通用 CRUD 路由工厂：一次定义，自动挂载 列表 / 详情 / 创建 / 更新 / 删除 五个端点。

用法：
    service = BaseService(Project, ProjectOut)
    router = crud_router("/projects", ["projects"], service,
                          ProjectCreate, ProjectUpdate, ProjectOut)

所有资源共用同一套契约（分页信封 `items/total/page/page_size` + 等值过滤），
前端 DataTable / PageShell 也按此契约消费，做到「加一个资源 = 加一个薄封装」。
"""
from typing import Any, Sequence, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db

CreateT = TypeVar("CreateT", bound=BaseModel)
UpdateT = TypeVar("UpdateT", bound=BaseModel)
OutT = TypeVar("OutT", bound=BaseModel)


def crud_router(
    prefix: str,
    tags: list[str],
    service: Any,
    create_schema: type[BaseModel],
    update_schema: type[BaseModel],
    out_schema: type[BaseModel],
    filter_fields: Sequence[str] | None = None,
    order_by: Any = None,
) -> APIRouter:
    router = APIRouter(prefix=prefix, tags=tags)
    filter_fields = list(filter_fields or [])
    resource = prefix.lstrip("/")

    @router.get("")
    async def list_items(
        request: Request,
        page: int = 1,
        page_size: int = 20,
        db: AsyncSession = Depends(get_db),
    ):
        page = max(1, page)  # 防 page<=0 导致 offset 负数
        page_size = min(max(page_size, 1), 100)  # 防过大分页拖垮 DB
        q = request.query_params
        filters = {f: q.get(f) for f in filter_fields if q.get(f) is not None}
        items, total = await service.list(
            db, page=page, page_size=page_size, filters=filters, order_by=order_by
        )
        return {"items": items, "total": total, "page": page, "page_size": page_size}

    @router.post("", status_code=201)
    async def create_item(payload: create_schema, db: AsyncSession = Depends(get_db)):
        obj = await service.create(db, payload)
        return out_schema.model_validate(obj)

    @router.get("/{obj_id}")
    async def get_item(obj_id: str, db: AsyncSession = Depends(get_db)):
        obj = await service.get(db, obj_id)
        if obj is None:
            raise HTTPException(404, f"{resource} not found")
        return out_schema.model_validate(obj)

    @router.put("/{obj_id}")
    async def update_item(obj_id: str, payload: update_schema, db: AsyncSession = Depends(get_db)):
        obj = await service.update(db, obj_id, payload)
        if obj is None:
            raise HTTPException(404, f"{resource} not found")
        return out_schema.model_validate(obj)

    @router.delete("/{obj_id}")
    async def delete_item(obj_id: str, db: AsyncSession = Depends(get_db)):
        ok = await service.delete(db, obj_id)
        if not ok:
            raise HTTPException(404, f"{resource} not found")
        return {"ok": True}

    return router
