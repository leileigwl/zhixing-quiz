"""API 冒烟：健康检查 + V4 学习工作台接口全部要求登录 + V2 旧路由已下线"""

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app


async def _client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def test_health_check():
    async with await _client() as client:
        resp = await client.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/api/v1/study/sets"),
        ("GET", "/api/v1/study/chapters/ch_x"),
        ("GET", "/api/v1/study/reviews/due"),
        ("POST", "/api/v1/study/rounds/rd_x/submit"),
        ("GET", "/api/v1/study/preferences"),
    ],
)
async def test_study_endpoints_require_auth(method, path):
    async with await _client() as client:
        resp = await client.request(method, path, json={})
    assert resp.status_code == 401
    assert resp.json()["code"] == 4010


@pytest.mark.parametrize(
    "path",
    ["/api/v1/quiz/generate", "/api/v1/report/generate", "/api/v1/knowledge/documents", "/api/v1/mastery/overview"],
)
async def test_v2_routes_removed(path):
    async with await _client() as client:
        resp = await client.post(path, json={})
    assert resp.status_code in (404, 405)
