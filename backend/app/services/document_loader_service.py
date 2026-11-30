"""文档解析服务（V4.0）：.pdf/.docx/.md/.txt 安全读取为全文，多编码兼容，供本地章节切分器使用。"""

from __future__ import annotations

import structlog

logger = structlog.get_logger()

SUPPORTED_FILE_TYPES = {"pdf", "docx", "md", "txt"}
TEXT_ENCODINGS = ("utf-8-sig", "utf-8", "gb18030")
MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
MAX_PDF_PAGES = 500


def _guard_docx_zip_bomb(file_path: str) -> None:
    """限制 docx/zip 解压后总体积，防止压缩炸弹耗尽 Worker 内存。"""
    import zipfile

    if not zipfile.is_zipfile(file_path):
        return
    with zipfile.ZipFile(file_path, "r") as zf:
        total_uncompressed = sum(info.file_size for info in zf.infolist())
    if total_uncompressed > MAX_DOCX_UNCOMPRESSED_BYTES:
        raise ValueError("Word 文档解压内容过大，疑似异常归档文件")


def _read_text_with_fallback(file_path: str) -> str:
    """依次尝试 UTF-8-SIG / UTF-8 / GB18030 解码文本，兼容 Windows 中文笔记。"""
    with open(file_path, "rb") as f:
        raw = f.read()

    if not raw.strip():
        return ""

    for encoding in TEXT_ENCODINGS:
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue

    raise ValueError("文档文本编码不受支持，请转换为 UTF-8 或 GBK/GB18030 后重新上传")


def _load_pdf(file_path: str) -> list[str]:
    """直接用 pypdf 逐页抽取文字（替代 langchain_community.PyPDFLoader，减少依赖面）。

    - 加密 PDF：先尝试空密码解密，失败则拒绝；
    - 页数上限 MAX_PDF_PAGES，防止超大/畸形 PDF 拖垮 Worker；
    - 单页抽取异常只跳过该页并记日志，不让整份文档失败。
    """
    from pypdf import PdfReader
    from pypdf.errors import PdfReadError

    try:
        reader = PdfReader(file_path)
        if reader.is_encrypted and not reader.decrypt(""):
            raise ValueError("PDF 已加密，请先移除密码后重新上传")
        total_pages = len(reader.pages)
    except PdfReadError as exc:
        raise ValueError("PDF 文件已损坏或格式不受支持") from exc

    if total_pages > MAX_PDF_PAGES:
        raise ValueError(f"PDF 页数过多（{total_pages} 页），单个文件最多 {MAX_PDF_PAGES} 页")

    pages: list[str] = []
    for index, page in enumerate(reader.pages):
        try:
            text = page.extract_text() or ""
        except Exception as exc:  # 单页畸形不影响其它页
            logger.warning("pdf_page_extract_failed", page=index, error=str(exc))
            continue
        pages.append(text)
    return pages


def _load_docx(file_path: str) -> str:
    """直接用 docx2txt 抽取 Word 文字。"""
    import docx2txt

    return docx2txt.process(file_path) or ""


def _load_documents(file_path: str, file_type: str) -> list[str]:
    """按文件类型加载为文本片段列表（PDF 每页一段，其余整篇一段）。"""
    file_type = file_type.lower().lstrip(".")

    if file_type == "pdf":
        pages = _load_pdf(file_path)
        if not any(p.strip() for p in pages):
            raise ValueError("PDF 未提取到有效文字内容（暂不支持纯图片扫描版 PDF）")
        return pages

    if file_type == "docx":
        _guard_docx_zip_bomb(file_path)
        text = _load_docx(file_path)
        if not text.strip():
            raise ValueError("Word 文档内容为空或未提取到有效文字")
        return [text]

    if file_type in {"md", "txt"}:
        text = _read_text_with_fallback(file_path)
        if not text.strip():
            raise ValueError("文档内容为空")
        return [text]

    raise ValueError(f"不支持的文件格式: {file_type}")


# ---------------------------------------------------------------- V4.0 学习工作台：全文加载


def sha256_hex(content: bytes) -> str:
    """上传内容 SHA-256，用于解析结果去重复用。"""
    import hashlib

    return hashlib.sha256(content).hexdigest()


def load_full_text(file_path: str, file_type: str) -> str:
    """加载整份文档为纯文本（Markdown 保留原始标题行，供本地章节切分器使用）。

    与 load_and_split 不同：不做向量分块；PDF 各页以空行拼接。
    """
    file_type = file_type.lower().lstrip(".")
    if file_type not in SUPPORTED_FILE_TYPES:
        raise ValueError(f"不支持的文件格式: {file_type}")

    if file_type in {"md", "txt"}:
        text = _read_text_with_fallback(file_path)
    else:
        text = "\n\n".join(_load_documents(file_path, file_type))

    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip():
        raise ValueError("文档内容为空或未提取到有效文字")
    return text.strip("\n")
