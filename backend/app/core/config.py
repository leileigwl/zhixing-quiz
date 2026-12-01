"""知行快刷（ZhiXing Quiz）后端配置与生产安全校验"""

from functools import lru_cache
from typing import Literal, Optional

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings

DEFAULT_INSECURE_JWT_SECRETS = {
    "",
    "change-me-in-production",
    "dev-only-insecure-secret-change-in-production",
}
MIN_PRODUCTION_JWT_SECRET_LEN = 32


def _first_non_empty(*values: object, fallback: str = "") -> str:
    """从多个候选项中选取第一个真实非空字符串（兼容测试中的 MagicMock）。"""
    for val in values:
        if isinstance(val, str) and val.strip():
            return val.strip()
    return fallback


class Settings(BaseSettings):
    # 运行环境
    app_env: Literal["development", "test", "production"] = "development"
    app_host: str = "0.0.0.0"
    app_port: int = 8000
    app_debug: bool = True
    log_level: str = "INFO"
    public_base_url: str = "http://localhost:8000"
    cors_origins: str = "*"

    # JWT 与鉴权
    jwt_secret: str = "dev-only-insecure-secret-change-in-production"
    jwt_expire_minutes: int = 43200  # 30 天
    allow_dev_login: bool = True

    # V4.1「一键体验」：每次点击新建一个隔离的临时体验账号（is_demo=1），到期由 worker 清理。
    # 默认关闭；部署时 DEMO_LOGIN_ENABLED=true 开启。体验账号的 JWT 与账号同时过期。
    demo_login_enabled: bool = False
    demo_user_ttl_hours: int = 24
    demo_login_ip_hourly_limit: int = 5
    demo_login_global_hourly_limit: int = 300
    demo_llm_daily_call_limit: int = 20

    # 邮箱验证码登录（H5 主登录通道）：通用 SMTP，切换阿里云 DirectMail 等服务商只需改环境变量
    # SMTP_ENABLED=false 可一键关闭真实发信（开发/测试回落到日志打印，生产接口返回 503）
    smtp_enabled: bool = True
    smtp_host: str = ""
    smtp_port: int = 465
    smtp_user: str = ""
    smtp_password: str = ""
    # 发件地址：SMTP_FROM 与 SMTP_FROM_EMAIL 两种写法都认
    smtp_from: str = Field(default="", validation_alias=AliasChoices("smtp_from", "smtp_from_email"))
    smtp_use_ssl: bool = True
    smtp_timeout_seconds: int = 10
    email_code_ttl_seconds: int = 600
    email_code_cooldown_seconds: int = 60
    email_code_daily_limit: int = 10
    email_code_max_attempts: int = 5
    email_code_ip_hourly_limit: int = 20
    email_verify_ip_limit_per_10min: int = 30
    # 反向代理传递真实客户端 IP 的请求头（如 1Panel/Nginx 的 X-Real-IP）；留空则取 TCP 对端地址
    client_ip_header: str = ""

    # 通用对话大模型配置（优先读取 LLM_*，未填写时兼容 DEEPSEEK_*）
    llm_api_key: str = ""
    llm_base_url: str = ""
    llm_model: str = ""
    llm_json_mode: bool = True
    llm_max_tokens: int = 4096
    # 透传给 OpenAI 兼容接口的额外请求体（JSON），如推理模型关闭思考：{"thinking": {"type": "disabled"}}
    llm_extra_body: str = ""
    # V4 Agent 层：备用模型（主模型熔断 / 持续 5xx 时降级）、舱壁并发、每用户每日 AI 调用上限（0=不限）
    llm_fallback_api_key: str = ""
    llm_fallback_base_url: str = ""
    llm_fallback_model: str = ""
    # V4.3 跨厂商主备：LLM_PRIMARY_* 配齐（含 key）时作为主模型，上面的 LLM_* 自动退为备用；
    # 缺 key 时只用 LLM_*（部署可先于 key 到位）。extra_body 按厂商各自配置，互不串用。
    llm_primary_api_key: str = ""
    llm_primary_base_url: str = ""
    llm_primary_model: str = ""
    llm_primary_extra_body: str = ""
    # LLM_FALLBACK_* 的 extra_body；不设时沿用 LLM_EXTRA_BODY（兼容 V4.1 行为）
    llm_fallback_extra_body: Optional[str] = None
    llm_max_concurrency: int = 8
    llm_timeout_seconds: float = 120.0
    llm_daily_call_limit_per_user: int = 300
    # V4.1 批改护栏：被标记（作答含注入 / 判分缺证据）时再用同一模型链做一次「逐字摘证据」复核（多一次调用，默认关）
    llm_grade_verifier_enabled: bool = False
    # V4.3 异步批改：一轮内并发批改的题数；每个用户同时在批改的轮数上限
    grade_question_concurrency: int = 3
    grade_user_concurrency: int = 2
    deepseek_api_key: str = ""
    deepseek_base_url: str = "https://api.deepseek.com"
    deepseek_model: str = "deepseek-chat"

    # Tavily 联网搜索
    tavily_api_key: str = ""
    enable_web_search: bool = True

    # 文本向量化 Embedding（优先读取 EMBEDDING_*，未填写时兼容 DASHSCOPE_*）
    embedding_api_key: str = ""
    embedding_base_url: str = ""
    embedding_model: str = ""
    dashscope_api_key: str = ""
    dashscope_embedding_model: str = "text-embedding-v4"
    dashscope_base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"

    # 知识库与 Chroma 向量存储（V2 优先使用独立 Chroma HTTP 服务，空 host 时兼容本地嵌入式）
    chroma_host: str = ""
    chroma_port: int = 8001
    chroma_ssl: bool = False
    chroma_persist_dir: str = "./data/chroma"
    kb_upload_dir: str = "./data/uploads"
    kb_max_documents_per_user: int = 10
    # V4.1 整书导入：单文件上限 20MB（nginx client_max_body_size 22m 同步）
    kb_max_file_size_mb: int = 20
    kb_chunk_size: int = 1000
    kb_chunk_overlap: int = 150
    kb_retrieve_top_k: int = 4

    # Redis 7 与 ARQ 异步/延迟任务队列
    redis_url: str = "redis://127.0.0.1:6379/0"
    enable_arq_queue: bool = False
    # V4.1 队列可靠性：高优先级队列（交卷批改 / 单章交互拆题）用 ARQ 默认队列，整书批量拆题走 bulk 队列
    arq_bulk_queue_name: str = "arq:queue:bulk"
    arq_embedded_bulk_worker: bool = True  # 默认在主 worker 进程内再起一个只消费 bulk 队列的 Worker
    arq_bulk_max_jobs: int = 4
    arq_max_jobs: int = 10  # 高优先级队列（交卷批改 / 单章拆题）并发；任务几乎都在等 LLM 的 IO
    job_max_attempts: int = 3
    job_backoff_base_seconds: float = 2.0
    job_backoff_max_seconds: float = 120.0
    bulk_per_user_concurrency: int = 2
    job_stale_seconds: int = 1000  # running 超过该时长（> bulk job_timeout 900s）视为 worker 崩溃，交给巡检回收
    job_lost_grace_seconds: int = 600  # 已投递但这么久仍未被消费，视为消息丢失，巡检重新投递
    # V4.1 整书切分：每块 token 上限与块间重叠（按整句）
    study_chunk_max_tokens: int = 6000
    study_chunk_overlap_tokens: int = 200

    # 限流、题量与超时
    quiz_rate_limit_per_minute: int = 5
    quiz_max_question_count: int = 15
    quiz_task_timeout_seconds: int = 180

    # 题目配图（DashScope 千问文生图）
    dashscope_image_model: str = "qwen-image-2.0"
    dashscope_image_api_key: str = ""
    dashscope_image_base_url: str = ""
    image_gen_size: str = "512*512"
    image_gen_daily_limit: int = 20
    image_gen_max_concurrency: int = 5

    # 对象存储（腾讯云 COS + 可选本地静态目录回落）
    cos_secret_id: str = ""
    cos_secret_key: str = ""
    cos_region: str = ""
    cos_bucket: str = ""
    cos_upload_prefix: str = "quiz-images/"
    cos_domain: str = ""
    allow_local_image_fallback: bool = True
    local_image_dir: str = "./data/static/quiz-images"

    # 微信小程序（含 V2 订阅消息模板）
    wechat_app_id: str = ""
    wechat_app_secret: str = ""
    wechat_subscribe_template_id: str = ""
    # V4.2：微信订阅消息复习提醒已下线（只保留邮件提醒）；保留开关仅作记录，代码里没有任何微信推送路径。
    wechat_reminder_enabled: bool = False

    # MySQL 8.0
    mysql_host: str = "127.0.0.1"
    mysql_port: int = 3306
    mysql_user: str = "root"
    mysql_password: str = "zhixing_dev_pass"
    mysql_database: str = "zhixing_quiz"
    mysql_charset: str = "utf8mb4"
    mysql_pool_minsize: int = 1
    mysql_pool_maxsize: int = 10
    mysql_auto_init: bool = True

    model_config = {"env_file": ".env", "env_file_encoding": "utf-8", "extra": "ignore"}

    def get_cors_origins_list(self) -> list[str]:
        origins = [item.strip() for item in self.cors_origins.split(",") if item.strip()]
        return origins or ["*"]

    @property
    def smtp_configured(self) -> bool:
        """SMTP 是否已配置到可发信的最小集合（主机 + 发件地址）。"""
        if not self.smtp_enabled:
            return False
        return bool(self.smtp_host.strip() and (self.smtp_from.strip() or self.smtp_user.strip()))

    def validate_runtime_security(self) -> None:
        """生产环境启动前强校验关键安全配置，防止弱密钥上线裸奔。"""
        if self.app_env != "production":
            return

        secret = (self.jwt_secret or "").strip()
        if secret in DEFAULT_INSECURE_JWT_SECRETS or len(secret) < MIN_PRODUCTION_JWT_SECRET_LEN:
            raise RuntimeError(
                "生产环境禁止使用默认或过短的 JWT_SECRET，请设置至少 32 位随机密钥"
            )


def resolve_llm_config(settings: object) -> tuple[str, str, str]:
    """解析生效的对话大模型配置：(api_key, base_url, model)。"""
    api_key = _first_non_empty(
        getattr(settings, "llm_api_key", None),
        getattr(settings, "deepseek_api_key", None),
    )
    base_url = _first_non_empty(
        getattr(settings, "llm_base_url", None),
        getattr(settings, "deepseek_base_url", None),
        fallback="https://api.deepseek.com",
    )
    model = _first_non_empty(
        getattr(settings, "llm_model", None),
        getattr(settings, "deepseek_model", None),
        fallback="deepseek-chat",
    )
    return api_key, base_url, model


def resolve_embedding_config(settings: object) -> tuple[str, str, str]:
    """解析生效的向量模型配置：(api_key, base_url, model)。"""
    api_key = _first_non_empty(
        getattr(settings, "embedding_api_key", None),
        getattr(settings, "dashscope_api_key", None),
    )
    base_url = _first_non_empty(
        getattr(settings, "embedding_base_url", None),
        getattr(settings, "dashscope_base_url", None),
        fallback="https://dashscope.aliyuncs.com/compatible-mode/v1",
    )
    model = _first_non_empty(
        getattr(settings, "embedding_model", None),
        getattr(settings, "dashscope_embedding_model", None),
        fallback="text-embedding-v4",
    )
    return api_key, base_url, model


@lru_cache
def get_settings() -> Settings:
    return Settings()
