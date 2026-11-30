"""统一业务异常定义"""


class QuizGenerationError(Exception):
    """题库生成失败"""

    def __init__(self, message: str = "题库生成失败，请稍后重试"):
        self.message = message
        super().__init__(self.message)


class ReportGenerationError(Exception):
    """报告生成失败"""

    def __init__(self, message: str = "报告生成失败，请稍后重试"):
        self.message = message
        super().__init__(self.message)


class ContentFilterError(Exception):
    """内容安全过滤异常"""

    def __init__(self, message: str = "输入内容包含不当内容，请修改后重试"):
        self.message = message
        super().__init__(self.message)


class AuthenticationError(Exception):
    """身份认证失败（HTTP 401）。

    code 默认 4010（前端会尝试静默重登）；V4.2：体验账号到期 / 已被清理用 4015（DEMO_EXPIRED），
    前端据此跳「体验结束了」页，而不是普通登录页。
    """

    DEFAULT = 4010
    DEMO_EXPIRED = 4015

    def __init__(self, message: str = "未登录或登录已过期", code: int = DEFAULT):
        self.message = message
        self.code = code
        super().__init__(self.message)


class AuthorizationError(Exception):
    """无权访问资源（HTTP 403）。

    code 默认 4003；V4.2 新增：4031 体验账号不能改偏好 / 提醒（DEMO_LOCKED），
    4032 只有体验账号才能「升级」（NOT_DEMO），4033 没绑邮箱不能开邮件提醒（NEEDS_EMAIL）。
    """

    DEFAULT = 4003
    DEMO_LOCKED = 4031
    NOT_DEMO = 4032
    NEEDS_EMAIL = 4033

    def __init__(self, message: str = "无权访问该资源", code: int = DEFAULT):
        self.message = message
        self.code = code
        super().__init__(self.message)


class KnowledgeBaseError(Exception):
    """知识库操作异常（格式/大小/数量校验失败、文档不存在或未就绪等）"""

    def __init__(self, message: str = "知识库操作失败"):
        self.message = message
        super().__init__(self.message)


class RateLimitError(Exception):
    """请求过于频繁触发限流"""

    def __init__(self, message: str = "操作过于频繁，请稍后再试"):
        self.message = message
        super().__init__(self.message)


class ResourceNotFoundError(Exception):
    """请求资源不存在"""

    def __init__(self, message: str = "请求的资源不存在"):
        self.message = message
        super().__init__(self.message)


class VerificationCodeError(Exception):
    """邮箱验证码校验失败（格式错误 / 错误或过期 / 尝试次数超限），HTTP 400，不触发前端静默重登。"""

    INVALID_EMAIL = 4011
    INVALID_OR_EXPIRED = 4012
    TOO_MANY_ATTEMPTS = 4013

    def __init__(self, message: str = "验证码错误或已过期", code: int = INVALID_OR_EXPIRED):
        self.message = message
        self.code = code
        super().__init__(self.message)


class ServiceUnavailableError(Exception):
    """依赖服务未配置或暂不可用（如生产环境缺 SMTP / Redis），HTTP 503。"""

    def __init__(self, message: str = "服务暂不可用，请稍后再试"):
        self.message = message
        super().__init__(self.message)


class InvalidUploadError(Exception):
    """上传文件不合法（类型 / 大小），HTTP 400，业务码 4002。"""

    def __init__(self, message: str = "上传文件不合法"):
        self.message = message
        super().__init__(message)
