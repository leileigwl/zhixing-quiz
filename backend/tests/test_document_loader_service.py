"""document_loader_service 单元测试（V4.0：整篇全文加载，无 langchain 依赖）"""

from unittest.mock import patch

import pytest

from app.services import document_loader_service
from app.services.document_loader_service import load_full_text


def _make_pdf(path, texts):
    """用 pypdf 生成带文字的真实 PDF（Helvetica，仅 ASCII），供解析回归测试使用。"""
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    for text in texts:
        page = writer.add_blank_page(width=612, height=792)
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})}
        )
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1"))
        page[NameObject("/Contents")] = writer._add_object(stream)
    with open(path, "wb") as f:
        writer.write(f)


def test_real_pdf_pages_joined(tmp_path):
    file_path = tmp_path / "sample.pdf"
    _make_pdf(file_path, ["Ebbinghaus forgetting curve page one", "Spaced repetition page two"])
    text = load_full_text(str(file_path), "pdf")
    assert "forgetting curve" in text and "Spaced repetition" in text
    assert text.index("forgetting") < text.index("Spaced")


def test_blank_pdf_friendly_error(tmp_path):
    from pypdf import PdfWriter

    file_path = tmp_path / "blank.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    with open(file_path, "wb") as f:
        writer.write(f)
    with pytest.raises(ValueError, match="扫描版 PDF"):
        load_full_text(str(file_path), "pdf")


def test_corrupted_pdf(tmp_path):
    file_path = tmp_path / "broken.pdf"
    file_path.write_bytes(b"%PDF-1.4 fake content")
    with pytest.raises(ValueError):
        load_full_text(str(file_path), "pdf")


def test_pdf_too_many_pages(tmp_path, monkeypatch):
    file_path = tmp_path / "many.pdf"
    _make_pdf(file_path, ["a", "b", "c"])
    monkeypatch.setattr(document_loader_service, "MAX_PDF_PAGES", 2)
    with pytest.raises(ValueError, match="页数过多"):
        load_full_text(str(file_path), "pdf")


def test_docx_dispatches_to_docx2txt(tmp_path):
    file_path = tmp_path / "sample.docx"
    file_path.write_bytes(b"fake docx content")
    with patch("docx2txt.process", return_value="Word 文档内容") as mock_process:
        assert load_full_text(str(file_path), "docx") == "Word 文档内容"
        mock_process.assert_called_once_with(str(file_path))


def test_docx_zip_bomb_rejected(tmp_path, monkeypatch):
    import zipfile

    file_path = tmp_path / "bomb.docx"
    with zipfile.ZipFile(file_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("word/document.xml", "0" * 4096)
    monkeypatch.setattr(document_loader_service, "MAX_DOCX_UNCOMPRESSED_BYTES", 1024)
    with pytest.raises(ValueError, match="解压内容过大"):
        load_full_text(str(file_path), "docx")


def test_utf8_bom_markdown_keeps_headings(tmp_path):
    file_path = tmp_path / "chapters.md"
    file_path.write_bytes("# 第一章\n内容\r\n# 第二章\n内容2\n".encode("utf-8-sig"))
    text = load_full_text(str(file_path), "md")
    assert text.startswith("# 第一章") and "\r" not in text
