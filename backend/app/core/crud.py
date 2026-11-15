"""通用 CRUD 服务基类（吸收 FastapiAdmin 的 SQLAlchemy 基座范式，适配本项目异步栈）。

任意资源只需 `service = BaseService(Model, OutSchema)` 即可获得
list（分页 + 等值过滤）/ get / create / update / delete，无需在每个 router 里重复写 SQL。
这是避免「web3D 后期一堆表格/列表/接口重做」的核心标准化手段：一次定义，处处复用。
"""
from __future__ import annotations

from typing import Any, Generic, Mapping, Sequence, TypeVar

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

ModelT = TypeVar("ModelT")
CreateT = TypeVar("CreateT", bound=BaseModel)
UpdateT = TypeVar("UpdateT", bound=BaseModel)
OutT = TypeVar("OutT", bound=BaseModel)


class BaseService(Generic[ModelT, CreateT, UpdateT, OutT]):
    def __init__(self, model: Any, out_schema: type[OutT]) -> None:
        self.model = model
        self.out_schema = out_schema

    async def list(
        self,
        db: AsyncSession,
        *,
        page: int = 1,
        page_size: int = 20,
        filters: Mapping[str, Any] | None = None,
        order_by: Any = None,
    ) -> tuple[list[OutT], int]:
        stmt = select(self.model)
        if filters:
            for key, value in filters.items():
                if value is not None:
                    stmt = stmt.where(getattr(self.model, key) == value)
        if order_by is not None:
            stmt = stmt.order_by(order_by)
        total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0
        rows: Sequence[Any] = (
            await db.execute(stmt.offset((page - 1) * page_size).limit(page_size))
        ).scalars().all()
        return [self.out_schema.model_validate(r) for r in rows], total

    async def get(self, db: AsyncSession, obj_id: str) -> Any:
        return (
            await db.execute(select(self.model).where(self.model.id == obj_id))
        ).scalar_one_or_none()

    async def create(self, db: AsyncSession, data: CreateT) -> Any:
        obj = self.model(**data.model_dump())
        db.add(obj)
        await db.commit()
        await db.refresh(obj)
        return obj

    async def update(self, db: AsyncSession, obj_id: str, data: UpdateT) -> Any:
        obj = await self.get(db, obj_id)
        if obj is None:
            return None
        for key, value in data.model_dump(exclude_unset=True).items():
            setattr(obj, key, value)
        await db.commit()
        await db.refresh(obj)
        return obj

    async def delete(self, db: AsyncSession, obj_id: str) -> bool:
        obj = await self.get(db, obj_id)
        if obj is None:
            return False
        await db.delete(obj)
        await db.commit()
        return True
