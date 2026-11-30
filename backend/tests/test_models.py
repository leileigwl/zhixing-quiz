"""通用模型测试"""

from app.models.common import ApiResponse


class TestApiResponse:
    def test_success(self):
        resp = ApiResponse.success(data={"foo": "bar"})
        assert resp.code == 0
        assert resp.message == "ok"
        assert resp.data == {"foo": "bar"}

    def test_error(self):
        resp = ApiResponse.error(code=5001, message="生成失败")
        assert resp.code == 5001
        assert resp.data is None
