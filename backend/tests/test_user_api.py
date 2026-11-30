"""用户系统 API 集成测试"""

from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.auth import create_token
from app.main import app


@pytest.fixture
def auth_header():
    """生成一个有效的 JWT token 用于测试。"""
    token = create_token(user_id=1, openid="test_openid_123")
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
class TestLoginAPI:
    async def test_login_success(self):
        """模拟微信登录成功"""
        mock_user = {
            "id": 1,
            "openid": "mock_openid",
            "nickname": "学习者",
            "avatar_url": "",
            "total_xp": 0,
        }

        with patch(
            "app.services.user_service.wx_code_to_openid",
            new_callable=AsyncMock,
            return_value="mock_openid",
        ), patch(
            "app.services.user_service.user_repository.find_user_by_openid",
            new_callable=AsyncMock,
            return_value=None,
        ), patch(
            "app.services.user_service.user_repository.create_user",
            new_callable=AsyncMock,
            return_value=mock_user,
        ):
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                resp = await client.post(
                    "/api/v1/user/login",
                    json={"code": "mock_wx_code"},
                )
            assert resp.status_code == 200
            body = resp.json()
            assert body["code"] == 0
            assert "token" in body["data"]
            assert body["data"]["user"]["nickname"] == "学习者"

    async def test_login_existing_user(self):
        """已注册用户登录"""
        mock_user = {
            "id": 5,
            "openid": "existing_openid",
            "nickname": "知行同学",
            "avatar_url": "https://example.com/avatar.png",
            "total_xp": 100,
        }

        with patch(
            "app.services.user_service.wx_code_to_openid",
            new_callable=AsyncMock,
            return_value="existing_openid",
        ), patch(
            "app.services.user_service.user_repository.find_user_by_openid",
            new_callable=AsyncMock,
            return_value=mock_user,
        ):
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                resp = await client.post(
                    "/api/v1/user/login",
                    json={"code": "mock_wx_code"},
                )
            assert resp.status_code == 200
            body = resp.json()
            assert body["data"]["user"]["id"] == 5
            assert body["data"]["user"]["total_xp"] == 100

    async def test_login_empty_code_rejected(self):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.post("/api/v1/user/login", json={"code": ""})
        assert resp.status_code == 422


@pytest.mark.asyncio
class TestProfileAPI:
    async def test_get_profile_success(self, auth_header):
        mock_user = {
            "id": 1,
            "openid": "test_openid_123",
            "nickname": "测试用户",
            "avatar_url": "",
            "total_xp": 18,
        }

        with patch(
            "app.services.user_service.user_repository.get_user_by_id",
            new_callable=AsyncMock,
            return_value=mock_user,
        ), patch(
            "app.services.user_service.study_repository.user_practice_stats",
            new_callable=AsyncMock,
            return_value={"rounds_completed": 3, "answers_passed": 12, "average_accuracy": 80},
        ):
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                resp = await client.get("/api/v1/user/profile", headers=auth_header)
            assert resp.status_code == 200
            body = resp.json()
            assert body["code"] == 0
            assert body["data"]["quiz_count"] == 3
            assert body["data"]["correct_count"] == 12
            assert body["data"]["average_accuracy"] == 80

    async def test_get_profile_unauthorized(self):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/api/v1/user/profile")
        assert resp.status_code == 401

    async def test_update_profile_success(self, auth_header):
        with patch(
            "app.services.user_service.user_repository.update_user_profile",
            new_callable=AsyncMock,
        ) as mock_update:
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                resp = await client.put(
                    "/api/v1/user/profile",
                    json={"nickname": "新昵称"},
                    headers=auth_header,
                )
            assert resp.status_code == 200
            mock_update.assert_called_once_with(1, "新昵称", None)
