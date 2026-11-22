#!/usr/bin/env python3
"""Offline PDF/OFD/XML reader. Python 3.9+, bundled pure-Python wheels only."""
import argparse
from collections import Counter
import hashlib
import io
import json
import logging
from pathlib import Path
import posixpath
import sys
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[1]


class ParseError(Exception):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def dependencies(required=None):
    if sys.version_info < (3, 9):
        raise ParseError("PYTHON_VERSION", "Python 3.9 or newer is required.")
    lock = json.loads((ROOT / "dependencies.lock.json").read_text(encoding="utf-8"))
    result = {}
    for dep in lock["dependencies"]:
        if required is not None and dep["name"] not in required:
            continue
        wheel = ROOT / dep["file"]
        if not wheel.is_file() or hashlib.sha256(wheel.read_bytes()).hexdigest() != dep["sha256"]:
            raise ParseError("DEPENDENCY_INTEGRITY", "Missing or damaged bundled dependency: " + dep["file"])
        sys.path.insert(0, str(wheel))
        result[dep["name"]] = {"version": dep["version"], "path": str(wheel)}
    import importlib
    for name in result:
        module = importlib.import_module({"defusedxml": "defusedxml.ElementTree"}.get(name, name))
        if not Path(module.__file__).is_relative_to(ROOT / "vendor"):
            raise ParseError("DEPENDENCY_ORIGIN", "Dependency did not load from this skill: " + module.__name__)
    return result


def local(tag):
    return tag.rsplit("}", 1)[-1]


def child(element, name):
    return next((e for e in element if local(e.tag) == name), None)


def child_text(element, name, default=""):
    item = child(element, name)
    return (item.text or "").strip() if item is not None else default


class Budget:
    def __init__(self, max_nodes):
        self.remaining = max_nodes

    def check(self, root):
        stack = [(root, 1)]
        while stack:
            node, depth = stack.pop()
            self.remaining -= 1
            if self.remaining < 0 or depth > 128:
                raise ParseError("LIMIT_EXCEEDED", "XML node budget or maximum depth (128) exceeded.")
            stack.extend((c, depth + 1) for c in node)


def xml_root(data, budget):
    from defusedxml import ElementTree
    from defusedxml.common import DefusedXmlException
    try:
        root = ElementTree.fromstring(data, forbid_dtd=True, forbid_entities=True, forbid_external=True)
    except DefusedXmlException as exc:
        raise ParseError("UNSAFE_XML", "DTD and XML entities are disabled: " + str(exc)) from exc
    except ElementTree.ParseError as exc:
        raise ParseError("INVALID_XML", str(exc)) from exc
    budget.check(root)
    return root


def xml_tree(root):
    return {"tag": root.tag, "attributes": dict(root.attrib), "text": root.text or "",
            "tail": root.tail or "", "children": [xml_tree(c) for c in root]}


def parse_xml(data, budget):
    root = xml_root(data, budget)
    return {"format": "xml", "status": "ok", "tree": xml_tree(root),
            "text": "".join(root.itertext()), "warnings": []}


def parse_pdf(data, password_file):
    messages = []

    class Capture(logging.Handler):
        def emit(self, record):
            messages.append("PDF diagnostic: " + record.getMessage())

    logger = logging.getLogger("pypdf")
    previous = (logger.handlers[:], logger.propagate, logger.level)
    logger.handlers, logger.propagate = [Capture()], False
    logger.setLevel(logging.WARNING)
    try:
        return read_pdf(data, password_file, messages)
    finally:
        logger.handlers, logger.propagate, logger.level = previous


def normalize_font_aliases(page):
    # Some electronic tickets reference one embedded stream twice. Resolve only
    # identical indirect references in memory; the original bytes remain intact.
    from pypdf.generic import DictionaryObject, IndirectObject
    pending = [page.get("/Resources")]
    visited = set()
    changed = False
    while pending:
        ref = pending.pop()
        if not ref:
            continue
        resources = ref.get_object()
        if not isinstance(resources, DictionaryObject) or id(resources) in visited:
            continue
        visited.add(id(resources))
        fonts = resources.get("/Font")
        for font_ref in fonts.get_object().values() if fonts else ():
            font = font_ref.get_object()
            descendants = font.get("/DescendantFonts")
            related_fonts = [font]
            if descendants:
                related_fonts.extend(item.get_object() for item in descendants.get_object())
            for related in related_fonts:
                desc_ref = related.get("/FontDescriptor")
                if not desc_ref:
                    continue
                desc = desc_ref.get_object()
                a, b = desc.get("/FontFile2"), desc.get("/FontFile3")
                if isinstance(a, IndirectObject) and a == b and "/FontFile" not in desc:
                    del desc["/FontFile2" if a.get_object().get("/Subtype") else "/FontFile3"]
                    changed = True
        objects = resources.get("/XObject")
        for obj in objects.get_object().values() if objects else ():
            form = obj.get_object()
            if form.get("/Subtype") == "/Form":
                pending.append(form.get("/Resources"))
    return changed


def read_pdf(data, password_file, warnings):
    from pypdf import PdfReader
    from pypdf.errors import DependencyError, PdfReadError
    try:
        reader = PdfReader(io.BytesIO(data))
        encrypted = reader.is_encrypted
        if encrypted:
            password = Path(password_file).read_text(encoding="utf-8").rstrip("\r\n") if password_file else ""
            if not reader.decrypt(password):
                raise ParseError("PDF_PASSWORD", "PDF needs a valid password; use --password-file.")
        pages = []
        for i, page in enumerate(reader.pages, 1):
            try:
                text = page.extract_text() or ""
            except PdfReadError as exc:
                if "More than one /FontFile" not in str(exc) or not normalize_font_aliases(page):
                    raise
                text = page.extract_text() or ""
                warnings.append("Equivalent embedded font references normalized for text extraction.")
            status = "ok" if text.strip() else "needs_ocr"
            pages.append({"page": i, "status": status, "text": text})
            if status == "needs_ocr":
                warnings.append("Page %d has no extractable text; it may be blank, scanned, or use outlines. OCR is not bundled." % i)
        if not pages:
            raise ParseError("EMPTY_DOCUMENT", "PDF contains no pages.")
        populated = sum(p["status"] == "ok" for p in pages)
        status = "ok" if populated == len(pages) else ("partial" if populated else "needs_ocr")
        metadata = {str(k).lstrip("/"): str(v) for k, v in (reader.metadata or {}).items()}
        return {"format": "pdf", "status": status, "metadata": metadata, "encrypted": encrypted,
                "pages": pages, "text": "\n\f\n".join(p["text"] for p in pages), "warnings": warnings}
    except DependencyError as exc:
        raise ParseError("UNSUPPORTED_PDF_ENCRYPTION", "AES-encrypted PDFs require a crypto backend not in this portable package. Supply a decrypted PDF.") from exc
    except PdfReadError as exc:
        raise ParseError("INVALID_PDF", str(exc)) from exc


class OFDArchive:
    """Read members in memory; never extract archive paths to the filesystem."""
    def __init__(self, data, budget, max_archive_bytes):
        try:
            self.zip = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile as exc:
            raise ParseError("INVALID_OFD", "OFD must be a ZIP container.") from exc
        self.budget = budget
        infos = self.zip.infolist()
        if len(infos) > 10000 or sum(i.file_size for i in infos) > max_archive_bytes:
            raise ParseError("LIMIT_EXCEEDED", "OFD expanded size or member count exceeds the limit.")
        names = [i.filename for i in infos]
        for name in names:
            if "\\" in name or name.startswith("/") or ":" in name or ".." in name.split("/"):
                raise ParseError("UNSAFE_ZIP", "Unsafe ZIP member path: " + name)
        if any(n > 1 for n in Counter(names).values()):
            raise ParseError("UNSAFE_ZIP", "Duplicate ZIP member names are ambiguous.")
        self.names, self.cache = set(names), {}

    def close(self):
        self.zip.close()

    def resolve(self, owner, reference):
        ref = reference.strip()
        if not ref or "\\" in ref or ":" in ref or "\x00" in ref:
            raise ParseError("UNSAFE_REFERENCE", "Invalid OFD reference: " + ref)
        path = posixpath.normpath(ref.lstrip("/") if ref.startswith("/") else posixpath.join(posixpath.dirname(owner), ref))
        if path == ".." or path.startswith("../"):
            raise ParseError("UNSAFE_REFERENCE", "OFD reference escapes the ZIP root: " + ref)
        return path

    def read(self, name):
        if name not in self.names:
            raise ParseError("MISSING_MEMBER", "OFD member not found: " + name)
        try:
            return self.zip.read(name)
        except (RuntimeError, zipfile.BadZipFile, NotImplementedError, zlib.error, EOFError) as exc:
            raise ParseError("INVALID_OFD", "Cannot read OFD member " + name + ": " + str(exc)) from exc

    def xml(self, name):
        if name not in self.cache:
            self.cache[name] = xml_root(self.read(name), self.budget)
        return self.cache[name]


def ofd_text_objects(root, path, template):
    objects = []
    for node in root.iter():
        if local(node.tag) != "TextObject":
            continue
        codes = [{"text": c.text or "", "attributes": dict(c.attrib)} for c in node.iter() if local(c.tag) == "TextCode"]
        objects.append({"id": node.get("ID", ""), "boundary": node.get("Boundary", ""),
                        "font": node.get("Font", ""), "size": node.get("Size", ""),
                        "source": path, "template": template, "text_codes": codes,
                        "text": "".join(c["text"] for c in codes)})
    return objects


def ofd_page(archive, path, templates, active=None, is_template=False):
    active = set() if active is None else active
    if path in active or len(active) >= 32:
        raise ParseError("INVALID_OFD", "Cyclic or excessively nested OFD template: " + path)
    active.add(path)
    root = archive.xml(path)
    objects = []
    for node in root:
        if local(node.tag) == "Template":
            template_id = node.get("TemplateID", "")
            if template_id not in templates:
                raise ParseError("MISSING_TEMPLATE", "OFD template ID not found: " + template_id)
            objects.extend(ofd_page(archive, templates[template_id], templates, active, True))
    objects.extend(ofd_text_objects(root, path, is_template))
    active.remove(path)
    return objects


def parse_ofd(data, budget, max_archive_bytes):
    archive = OFDArchive(data, budget, max_archive_bytes)
    try:
        root = archive.xml("OFD.xml")
        if local(root.tag) != "OFD":
            raise ParseError("INVALID_OFD", "OFD.xml must contain an OFD root element.")
        pages, documents, attachments, warnings = [], [], [], []
        attachment_partial = False
        bodies = [e for e in root if local(e.tag) == "DocBody"]
        if not bodies:
            raise ParseError("INVALID_OFD", "No DocBody found in OFD.xml.")
        for doc_index, body in enumerate(bodies, 1):
            doc_path = archive.resolve("OFD.xml", child_text(body, "DocRoot"))
            doc = archive.xml(doc_path)
            if local(doc.tag) != "Document":
                raise ParseError("INVALID_OFD", "DocRoot does not point to a Document element.")
            info = child(body, "DocInfo")
            documents.append({"document": doc_index, "source": doc_path,
                              "metadata": xml_tree(info) if info is not None else None})
            templates = {}
            common = child(doc, "CommonData")
            if common is not None:
                for t in common:
                    if local(t.tag) == "TemplatePage":
                        templates[t.get("ID", "")] = archive.resolve(doc_path, t.get("BaseLoc", ""))
            page_list = child(doc, "Pages")
            if page_list is None:
                raise ParseError("INVALID_OFD", "Document contains no Pages index.")
            for index, page in enumerate((p for p in page_list if local(p.tag) == "Page"), 1):
                path = archive.resolve(doc_path, page.get("BaseLoc", ""))
                objects = ofd_page(archive, path, templates)
                text = "\n".join(obj["text"] for obj in objects if obj["text"])
                status = "ok" if text.strip() else "needs_ocr"
                pages.append({"page": len(pages) + 1, "document": doc_index, "document_page": index,
                              "id": page.get("ID", ""), "source": path, "objects": objects,
                              "status": status, "text": text})
                if status == "needs_ocr":
                    warnings.append("OFD page %d has no TextCode text; images or outlined glyphs need OCR, which is not bundled." % len(pages))
            attachment_ref = child_text(doc, "Attachments")
            if attachment_ref:
                attachment_index = archive.resolve(doc_path, attachment_ref)
                index_root = archive.xml(attachment_index)
                for item in index_root:
                    if local(item.tag) != "Attachment":
                        continue
                    path = archive.resolve(attachment_index, child_text(item, "FileLoc"))
                    payload = archive.read(path)
                    attachment = {"document": doc_index, "source": path, "attributes": dict(item.attrib), "bytes": len(payload)}
                    if path.lower().endswith(".xml") or item.get("Format", "").lower() == "xml":
                        try:
                            attachment["tree"] = xml_tree(xml_root(payload, budget))
                        except ParseError as exc:
                            if exc.code == "LIMIT_EXCEEDED":
                                raise
                            attachment["error"] = {"code": exc.code, "message": str(exc)}
                            warnings.append("XML attachment could not be parsed: " + path)
                            attachment_partial = True
                    attachments.append(attachment)
        if not pages:
            raise ParseError("EMPTY_DOCUMENT", "OFD contains no pages.")
        populated = sum(p["status"] == "ok" for p in pages)
        status = "ok" if populated == len(pages) else ("partial" if populated else "needs_ocr")
        if attachment_partial:
            status = "partial"
        return {"format": "ofd", "status": status, "documents": documents, "pages": pages,
                "attachments": attachments, "text": "\n\f\n".join(p["text"] for p in pages), "warnings": warnings}
    finally:
        archive.close()


def positive_number(value):
    value = float(value)
    if not 0 < value < float("inf"):
        raise argparse.ArgumentTypeError("Expected a finite number greater than zero.")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", help="Local PDF, OFD or XML path")
    parser.add_argument("--self-check", action="store_true", help="Check bundled dependency integrity and imports")
    parser.add_argument("--format", choices=("auto", "pdf", "ofd", "xml"), default="auto", help="Input format (default: auto)")
    parser.add_argument("--output-format", choices=("json", "text"), default="json")
    parser.add_argument("-o", "--output", help="Write a new UTF-8 file; existing files are preserved")
    parser.add_argument("--password-file", help="UTF-8 password file for supported encrypted PDFs")
    parser.add_argument("--max-input-mb", type=positive_number, default=32, help="Input size limit in MiB (default: 32)")
    parser.add_argument("--max-archive-mb", type=positive_number, default=128, help="OFD expanded size limit in MiB (default: 128)")
    parser.add_argument("--max-nodes", type=int, default=200000, help="Total XML element limit (default: 200000)")
    args = parser.parse_args()
    if not args.self_check and not args.input:
        parser.error("input or --self-check is required")
    try:
        if args.self_check:
            deps = dependencies()
            print(json.dumps({"ok": True, "python": sys.version.split()[0], "dependencies": deps}, ensure_ascii=False, indent=2))
            return 0
        source = Path(args.input).expanduser().resolve()
        if not source.is_file():
            raise ParseError("INPUT_NOT_FOUND", "Input file does not exist: " + str(source))
        if source.stat().st_size > args.max_input_mb * 1024 * 1024:
            raise ParseError("LIMIT_EXCEEDED", "Input exceeds --max-input-mb.")
        if args.output:
            destination = Path(args.output).expanduser().resolve()
            if destination == source or destination.exists():
                raise ParseError("OUTPUT_EXISTS", "Choose a new output path; existing files are not overwritten.")
        if args.max_nodes <= 0:
            raise ParseError("LIMIT_EXCEEDED", "--max-nodes must be greater than zero.")
        data = source.read_bytes()
        kind = args.format
        if kind == "auto":
            if data[:1024].lstrip().startswith(b"%PDF-"):
                kind = "pdf"
            elif zipfile.is_zipfile(io.BytesIO(data)):
                kind = "ofd"
            elif source.suffix.lower() == ".xml" or data.lstrip().startswith((b"<", b"\xef\xbb\xbf<", b"\xff\xfe", b"\xfe\xff")):
                kind = "xml"
            else:
                raise ParseError("UNSUPPORTED_FORMAT", "Expected PDF, OFD or XML; use --format to specify explicitly.")
        budget = Budget(args.max_nodes)
        dependencies() if kind == "pdf" else dependencies({"defusedxml"})
        if kind == "pdf":
            result = parse_pdf(data, args.password_file)
        elif kind == "ofd":
            result = parse_ofd(data, budget, int(args.max_archive_mb * 1024 * 1024))
        else:
            result = parse_xml(data, budget)
        result.update({"schema_version": "1.0", "source": str(source), "input_sha256": hashlib.sha256(data).hexdigest()})
        output = json.dumps(result, ensure_ascii=False, indent=2) if args.output_format == "json" else result["text"]
        if args.output_format == "text":
            for warning in result["warnings"]:
                print("Warning: " + warning, file=sys.stderr)
        if args.output:
            with destination.open("x", encoding="utf-8") as stream:
                stream.write(output + "\n")
        else:
            if hasattr(sys.stdout, "reconfigure"):
                sys.stdout.reconfigure(encoding="utf-8")
            print(output)
        return 0
    except ParseError as exc:
        error = {"code": exc.code, "message": str(exc)}
    except (OSError, ValueError, ImportError, KeyError, RecursionError, zipfile.BadZipFile, NotImplementedError) as exc:
        error = {"code": "PARSE_ERROR", "message": str(exc)}
    print(json.dumps({"ok": False, "error": error}, ensure_ascii=False), file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
