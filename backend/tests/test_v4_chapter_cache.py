"""章节讲义 Redis 缓存：命中跳过数据库、校验 user_id、写入时带 ETag。"""

from unittest.mock import AsyncMock, patch

from app.services import study_service

CHAPTER = {
    "chapter_id": "ch1", "set_id": "s1", "set_title": "书", "title": "第一章", "order_index": 1,
    "extract_status": "outlined", "handout_markdown": "讲义", "etag_version": 3,
}


async def test_cache_hit_skips_db():
    cached = {"user_id": 7, "etag": 'W/"ch1-3"', "body": {"title": "缓存"}}
    with patch.object(study_service, "cache_get_json", AsyncMock(return_value=cached)), patch.object(
        study_service.repo, "get_chapter", AsyncMock()
    ) as get_chapter:
        body, etag = await study_service.get_chapter_for_study(7, "ch1")
    assert body == {"title": "缓存"} and etag == 'W/"ch1-3"'
    get_chapter.assert_not_called()


async def test_cache_for_other_user_is_ignored_and_refilled():
    cached = {"user_id": 8, "etag": "x", "body": {}}
    setter = AsyncMock()
    with patch.object(study_service, "cache_get_json", AsyncMock(return_value=cached)), patch.object(
        study_service.repo, "get_chapter", AsyncMock(return_value=CHAPTER)
    ), patch.object(study_service, "cache_set_json", setter):
        body, etag = await study_service.get_chapter_for_study(7, "ch1")
    assert etag == 'W/"ch1-3"' and body["handout_markdown"] == "讲义" and body["questions"] == []
    key, value = setter.call_args.args[:2]
    assert key == "zx:v4:chapter:ch1" and value["user_id"] == 7 and value["etag"] == etag


async def test_invalidate_deletes_each_key():
    deleter = AsyncMock()
    with patch.object(study_service, "cache_delete", deleter):
        await study_service.invalidate_chapter_cache("a", "b")
    assert [c.args[0] for c in deleter.call_args_list] == ["zx:v4:chapter:a", "zx:v4:chapter:b"]
