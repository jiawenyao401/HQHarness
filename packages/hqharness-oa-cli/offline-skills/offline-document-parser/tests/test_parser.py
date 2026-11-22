"""Portable acceptance suite. Only the Python standard library is required."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import shutil
import sys
import tempfile
import unittest
import zipfile
import zlib

BASE = Path(__file__).resolve().parents[1]
SKILL = Path(os.environ.get("PARSER_SKILL", BASE if (BASE / "scripts/parse.py").is_file() else BASE / "offline-document-parser"))
SCRIPT = SKILL / "scripts" / "parse.py"


def pdf_bytes(text=True):
    stream = zlib.compress(b"BT /F1 12 Tf 50 750 Td (Invoice 20261107 Total 123.45) Tj ET" if text else b"")
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            b"<< /Filter /FlateDecode /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream"]
    data = b"%PDF-1.4\n"
    offsets = [0]
    for i, obj in enumerate(objs, 1):
        offsets.append(len(data))
        data += str(i).encode() + b" 0 obj\n" + obj + b"\nendobj\n"
    xref = len(data)
    data += b"xref\n0 6\n0000000000 65535 f \n"
    data += b"".join(("%010d 00000 n \n" % n).encode() for n in offsets[1:])
    return data + ("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % xref).encode()


def ofd_bytes(path):
    ns = 'xmlns:o="http://www.ofdspec.org/2016"'
    entries = {
        "OFD.xml": '<o:OFD '+ns+'><o:DocBody><o:DocInfo><o:Title>测试电子发票</o:Title></o:DocInfo><o:DocRoot>Doc_0/Document.xml</o:DocRoot></o:DocBody></o:OFD>',
        "Doc_0/Document.xml": '<o:Document '+ns+'><o:CommonData><o:TemplatePage ID="9" BaseLoc="Tpl/Content.xml"/></o:CommonData><o:Pages><o:Page ID="1" BaseLoc="Pages/P1.xml"/><o:Page ID="2" BaseLoc="/Doc_0/Pages/P2.xml"/></o:Pages><o:Attachments>Attachments/Index.xml</o:Attachments></o:Document>',
        "Doc_0/Pages/P1.xml": '<o:Page '+ns+'><o:Template TemplateID="9"/><o:Content><o:Layer><o:TextObject ID="10" Boundary="1 2 30 4"><o:TextCode X="0" Y="3">发票号码：12345678901234567890</o:TextCode></o:TextObject><o:TextObject ID="11"><o:TextCode>价税合计：123.45</o:TextCode></o:TextObject></o:Layer></o:Content></o:Page>',
        "Doc_0/Pages/P2.xml": '<o:Page '+ns+'><o:Content><o:Layer><o:ImageObject ID="20" ResourceID="99"/></o:Layer></o:Content></o:Page>',
        "Doc_0/Tpl/Content.xml": '<o:Page '+ns+'><o:Content><o:Layer><o:TextObject ID="90"><o:TextCode>电子发票</o:TextCode></o:TextObject></o:Layer></o:Content></o:Page>',
        "Doc_0/Attachments/Index.xml": '<o:Attachments '+ns+'><o:Attachment ID="30" Name="invoice.xml" Format="XML"><o:FileLoc>../Data/invoice.xml</o:FileLoc></o:Attachment></o:Attachments>',
        "Doc_0/Data/invoice.xml": '<Invoice><Number>12345678901234567890</Number><Total>123.45</Total></Invoice>',
    }
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, content in entries.items():
            z.writestr(name, content)


def fixtures(root):
    root.mkdir(parents=True, exist_ok=True)
    (root / "invoice.pdf").write_bytes(pdf_bytes())
    (root / "blank.pdf").write_bytes(pdf_bytes(False))
    (root / "invoice.xml").write_text('<i:Invoice xmlns:i="urn:invoice" currency="CNY"><i:Number>12345678901234567890</i:Number><i:Buyer>甲方<note>有限</note>公司</i:Buyer><i:Total>123.45</i:Total><i:Total>0.00</i:Total></i:Invoice>', encoding="utf-8")
    ofd_bytes(root / "invoice.ofd")


class ParserTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        fixtures(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def run_cli(self, *args, expect=0):
        proc = subprocess.run([sys.executable, "-I", "-S", str(SCRIPT), *map(str, args)], capture_output=True, text=True, timeout=30)
        self.assertEqual(proc.returncode, expect, proc.stderr + proc.stdout)
        return proc

    def parse(self, name, *args):
        return json.loads(self.run_cli(self.root / name, *args).stdout)

    def test_self_check_without_site_packages(self):
        r = json.loads(self.run_cli("--self-check").stdout)
        self.assertTrue(r["ok"])
        self.assertEqual(r["dependencies"]["pypdf"]["version"], "6.18.1")

    def test_pdf_text_and_page_numbers(self):
        r = self.parse("invoice.pdf")
        self.assertEqual(r["format"], "pdf")
        self.assertIn("Invoice 20261107 Total 123.45", r["text"])
        self.assertEqual(r["pages"][0]["page"], 1)

    def test_blank_pdf_does_not_claim_text_success(self):
        r = self.parse("blank.pdf")
        self.assertEqual(r["status"], "needs_ocr")
        self.assertTrue(r["warnings"])

    def test_xml_preserves_namespaces_attributes_repeats_and_tail(self):
        r = self.parse("invoice.xml")
        tree = r["tree"]
        self.assertEqual(tree["tag"], "{urn:invoice}Invoice")
        self.assertEqual(tree["attributes"], {"currency": "CNY"})
        self.assertEqual(tree["children"][1]["children"][0]["tail"], "公司")
        self.assertEqual([c["text"] for c in tree["children"][-2:]], ["123.45", "0.00"])
        self.assertIn("甲方有限公司", r["text"])

    def test_xml_utf16_encoding(self):
        (self.root / "wide.xml").write_bytes('<?xml version="1.0" encoding="UTF-16"?><x>中文金额</x>'.encode("utf-16"))
        self.assertEqual(self.parse("wide.xml")["tree"]["text"], "中文金额")

    def test_ofd_pages_template_positions_and_xml_attachment(self):
        r = self.parse("invoice.ofd")
        self.assertEqual(r["format"], "ofd")
        self.assertEqual(len(r["pages"]), 2)
        self.assertIn("电子发票", r["pages"][0]["text"])
        self.assertIn("12345678901234567890", r["pages"][0]["text"])
        self.assertEqual(r["pages"][0]["objects"][-2]["boundary"], "1 2 30 4")
        self.assertEqual(r["pages"][1]["status"], "needs_ocr")
        self.assertEqual(r["status"], "partial")
        self.assertEqual(r["attachments"][0]["tree"]["children"][1]["text"], "123.45")

    def test_dtd_and_external_entity_rejected(self):
        (self.root / "attack.xml").write_text('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>')
        p = self.run_cli(self.root / "attack.xml", expect=2)
        self.assertEqual(json.loads(p.stderr)["error"]["code"], "UNSAFE_XML")

    def test_malformed_xml_and_wrong_format_are_errors(self):
        (self.root / "broken.xml").write_text('<x>')
        self.run_cli(self.root / "broken.xml", expect=2)
        (self.root / "unknown.bin").write_bytes(b"other")
        self.run_cli(self.root / "unknown.bin", expect=2)

    def test_missing_ofd_page_is_error(self):
        with zipfile.ZipFile(self.root / "bad.ofd", "w") as z:
            z.writestr("OFD.xml", '<OFD><DocBody><DocRoot>missing.xml</DocRoot></DocBody></OFD>')
        p = self.run_cli(self.root / "bad.ofd", expect=2)
        self.assertIn("MISSING_MEMBER", p.stderr)

    def test_damaged_ofd_compression_returns_json_error(self):
        source = self.root / 'invoice.ofd'
        with zipfile.ZipFile(source) as z:
            info = z.getinfo('OFD.xml')
            offset = info.header_offset + 30 + len(info.filename.encode()) + len(info.extra)
        data = bytearray(source.read_bytes())
        data[offset] = 7  # DEFLATE BTYPE=3 is reserved and invalid.
        (self.root / 'damaged.ofd').write_bytes(data)
        p = self.run_cli(self.root / 'damaged.ofd', expect=2)
        self.assertEqual(json.loads(p.stderr)['error']['code'], 'INVALID_OFD')

    def test_zip_traversal_rejected_without_extracting(self):
        with zipfile.ZipFile(self.root / "evil.ofd", "w") as z:
            z.writestr("../escape.xml", '<x/>')
            z.writestr("OFD.xml", '<OFD/>')
        p = self.run_cli(self.root / "evil.ofd", expect=2)
        self.assertIn("UNSAFE_ZIP", p.stderr)
        self.assertFalse((self.root.parent / "escape.xml").exists())

    def test_size_limit(self):
        p = self.run_cli(self.root / "invoice.xml", "--max-input-mb", "0.00001", expect=2)
        self.assertIn("LIMIT_EXCEEDED", p.stderr)

    def test_node_and_depth_limits(self):
        p = self.run_cli(self.root / "invoice.xml", "--max-nodes", "2", expect=2)
        self.assertIn("LIMIT_EXCEEDED", p.stderr)
        (self.root / "deep.xml").write_text('<a>' * 129 + '</a>' * 129)
        self.assertIn("LIMIT_EXCEEDED", self.run_cli(self.root / "deep.xml", expect=2).stderr)

    def test_ofd_expanded_size_limit(self):
        p = self.run_cli(self.root / "invoice.ofd", "--max-archive-mb", "0.00001", expect=2)
        self.assertIn("LIMIT_EXCEEDED", p.stderr)

    def test_corrupt_dependency_fails_without_installing(self):
        copy = self.root / "skill with spaces"
        shutil.copytree(SKILL, copy)
        wheel = next((copy / "vendor").glob('pypdf-*.whl'))
        wheel.write_bytes(b'corrupt')
        p = subprocess.run([sys.executable, '-I', '-S', str(copy / 'scripts/parse.py'), '--self-check'], capture_output=True, text=True, timeout=30)
        self.assertEqual(p.returncode, 2)
        self.assertEqual(json.loads(p.stderr)['error']['code'], 'DEPENDENCY_INTEGRITY')

    def test_rc4_password_and_bad_password(self):
        sys.path[:0] = [str(p) for p in (SKILL / 'vendor').glob('*.whl')]
        from pypdf import PdfReader, PdfWriter
        writer = PdfWriter()
        writer.append(PdfReader(self.root / 'invoice.pdf'))
        writer.encrypt('offline-secret', algorithm='RC4-128')
        with (self.root / 'encrypted.pdf').open('wb') as f:
            writer.write(f)
        p = self.run_cli(self.root / 'encrypted.pdf', expect=2)
        self.assertEqual(json.loads(p.stderr)['error']['code'], 'PDF_PASSWORD')
        password = self.root / 'password.txt'
        password.write_text('offline-secret\n')
        self.assertIn('Total 123.45', self.parse('encrypted.pdf', '--password-file', password)['text'])

    def test_missing_optional_xml_attachment_marks_partial(self):
        source = self.root / 'invoice.ofd'
        with zipfile.ZipFile(source) as z:
            entries = {n: z.read(n) for n in z.namelist()}
        entries['Doc_0/Data/invoice.xml'] = b'<broken>'
        with zipfile.ZipFile(self.root / 'bad-attachment.ofd', 'w') as z:
            for name, data in entries.items():
                z.writestr(name, data)
        r = self.parse('bad-attachment.ofd')
        self.assertEqual(r['status'], 'partial')
        self.assertEqual(r['attachments'][0]['error']['code'], 'INVALID_XML')

    def test_invalid_pdf_returns_one_json_error(self):
        (self.root / 'invalid.pdf').write_bytes(b'%PDF-1.4\ninvalid')
        p = self.run_cli(self.root / 'invalid.pdf', expect=2)
        self.assertEqual(json.loads(p.stderr)['error']['code'], 'INVALID_PDF')

    def test_output_file_and_source_protection(self):
        source = self.root / "invoice.pdf"
        before = hashlib.sha256(source.read_bytes()).hexdigest()
        out = self.root / "result.txt"
        self.run_cli(source, "--output-format", "text", "-o", out)
        self.assertIn("Total 123.45", out.read_text())
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), before)
        self.run_cli(source, "-o", source, expect=2)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--fixtures":
        fixtures(Path(sys.argv[2]))
    else:
        unittest.main(verbosity=2)
