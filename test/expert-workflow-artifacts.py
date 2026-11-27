"""Linux acceptance of the migrated scripts against explicit synthetic documents."""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1] / 'packages/dsh-expert-workflows/skills'


def run(skill, script, *args):
    result = subprocess.run([sys.executable, str(ROOT / skill / 'scripts' / script), *map(str, args)],
                            cwd=ROOT / skill, text=True, capture_output=True)
    if result.returncode:
        raise AssertionError(result.stdout + result.stderr)
    return result.stdout


class MigratedArtifacts(unittest.TestCase):
    def test_assessment_verification_rejects_false_success_and_failed_sources(self):
        scripts = ROOT / 'project-assessment/scripts'
        sys.path.insert(0, str(scripts))
        spec = importlib.util.spec_from_file_location('assessment_gate', scripts / 'render_report.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source.json'
            entries = [{'id': 'E1', 'filename': source.name}]
            for content in ('{"isError":true,"error":{"code":"key_model_access_denied"}}',
                            '{"result":{"success":false}}', '<title>会员登录</title>',
                            '{"title":"会员登录 - 企查查"}',
                            json.dumps({'content': [{'text': '{"isError":true}'}]})):
                source.write_text(content)
                with self.subTest(content=content), self.assertRaisesRegex(ValueError, 'Failed or login-page'):
                    module._verification_limits({'verification': {'registration': {
                        'status': 'verified', 'evidence_ids': ['E1']}}}, entries, root)
            source.write_text('{"company":"合成主体","success":true}')
            data = {'verification': {'registration': {'status': 'verified', 'evidence_ids': ['E1']}},
                    'personnel_live_verified': False, 'summary': {'compliance': '主体已核验；司法未核验'}}
            limits = module._verification_limits(data, entries, root)
            self.assertTrue(any('司法' in item for item in limits))
            self.assertFalse(any(item.startswith('工商主体') for item in limits))
            for phrase in ('核验已完成，证据链充分', '工商司法未穿透，但证据链充分', '全部核验完成'):
                data['summary']['compliance'] = phrase
                with self.subTest(phrase=phrase), self.assertRaisesRegex(ValueError, '核验门禁'):
                    module._verification_limits(data, entries, root)
            data['summary']['compliance'] = '禁止声称“证据链充分”；人员未实时核验'
            self.assertTrue(module._verification_limits(data, entries, root))
            data['verification']['registration']['evidence_ids'] = ['missing']
            with self.assertRaisesRegex(ValueError, 'requires indexed evidence'):
                module._verification_limits(data, entries, root)

    def test_drafting_uses_real_template_and_preserves_its_tables(self):
        run('document-drafting', 'validate_template.py', '--template', 'project')
        contract = json.loads(run('document-drafting', 'template_fill_tool.py', '--template', 'project', '--json'))
        self.assertTrue(contract)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            payload = root / 'input.json'
            payload.write_text(json.dumps({'company_name': 'DSH合成验收公司', 'values': {}}, ensure_ascii=False))
            output = root / 'draft.docx'
            run('document-drafting', 'build_draft_docx.py', '--input', payload, '--output', output)
            from docx import Document
            document = Document(output)
            template = Document(ROOT / 'document-drafting/templates/project-template.docx')
            self.assertEqual(len(document.tables), len(template.tables))
            self.assertIn('DSH合成验收公司', '\n'.join(p.text for p in document.paragraphs))

    def test_contract_reader_and_comments_share_exact_lines_without_changing_body(self):
        from docx import Document
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'contract.docx'
            document = Document()
            document.add_paragraph('合成投资合同验收')
            document.add_paragraph('投资款支付期限尚未约定。')
            document.add_paragraph('本合同仅用于功能测试。')
            document.save(source)
            before = hashlib.sha256(source.read_bytes()).hexdigest()
            page = json.loads(run('investment-contract-review', 'read_contract.py', '--input', source, '--limit', '2'))
            self.assertEqual(page['next_offset'], 3)
            self.assertEqual(page['lines'][1], {'line': 2, 'text': '投资款支付期限尚未约定。'})
            manifest = root / 'review-v1.txt'
            manifest.write_text('''@@ANNOTATION
ID: R-001
SEVERITY: 需人工复核
CLAUSE: 无明确条款号
SOURCE_LINE: 2
TARGET_OCCURRENCE: 1
@@TARGET
投资款支付期限尚未约定
@@COMMENT
问题：商业风险，支付期限未明确。
依据：知识库未检索到充分依据，需人工复核。
建议：由合同各方确认支付期限。
@@END
''')
            run('investment-contract-review', 'annotate-contract-docx.py', source, '--manifest', manifest, '--preflight')
            run('investment-contract-review', 'annotate-contract-docx.py', source, '--manifest', manifest, '--batch-id', '20261123-120000', '--delete-manifest')
            outputs = [p for p in root.glob('*.docx') if p != source]
            self.assertEqual(len(outputs), 1)
            run('investment-contract-review', 'annotate-contract-docx.py', outputs[0], '--verify-only', '--source', source)
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), before)
            self.assertFalse(manifest.exists())
            with zipfile.ZipFile(outputs[0]) as archive:
                self.assertIn('word/comments.xml', archive.namelist())

    def test_assessment_renders_evidence_backed_snapshot_and_rejects_tampering(self):
        scripts = ROOT / 'project-assessment/scripts'
        sys.path.insert(0, str(scripts))
        spec = importlib.util.spec_from_file_location('assessment_renderer', scripts / 'render_report.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            evidence = root / 'source.json'
            evidence.write_text('{"synthetic":true}')
            (root / 'index.json').write_text(json.dumps({'entries': [{'id': 'TEST-E01', 'filename': 'source.json', 'sha256': hashlib.sha256(evidence.read_bytes()).hexdigest(), 'source_run': 'synthetic-dsh-acceptance', 'result_saved_at_utc': '2026-11-23T04:00:00+00:00'}]}))
            data = {'project_name': '合成验收项目', 'test_only': True, 'assessment_date': '2026-11-23', 'personnel_live_verified': False,
                    'anchor': {'name': '合成测试企业', 'uscc': 'TEST'},
                    'summary': {'recommendation': '补充核验', 'compliance': '一般关注', 'business': '灰色', 'competition': '灰色', 'reasons': ['合成材料'], 'actions': ['补齐真实材料']},
                    'evidence_descriptions': {'TEST-E01': '合成验收证据'},
                    'controller': {'name': '测试人员', 'direct_ratio': '35.4938%', 'note': '未实时核验', 'evidence_ids': ['TEST-E01']},
                    'shareholders': [{'name': '测试人员', 'ratio': '35.4938%', 'evidence_ids': ['TEST-E01']}],
                    'claims': [{'id': 'P01', 'statement': '合成业务主张', 'status': '待验证', 'conclusion': '未提供材料', 'evidence_ids': []}],
                    'competitors': [{'name': '合成竞品', 'finding': '未验证', 'evidence_ids': ['TEST-E01']}],
                    'sections': [{'key': key, 'paragraphs': [{'text': '功能测试；不构成真实项目核验。', 'evidence_ids': ['TEST-E01']}]} for key in ('scope','ownership','compliance','history','claims','technology','commercialization','team','industry','competition','gaps','interview','conditions','sources')]}
            output = root / 'report.docx'
            module.render_report(data, root, output)
            from docx import Document
            document = Document(output)
            self.assertTrue(any('核验边界' in p.text and '人员风险未实时核验' in p.text for p in document.paragraphs))
            self.assertEqual(len([p for p in document.paragraphs if p.style.name == 'Heading 1']), 14)
            self.assertGreaterEqual(len(document.inline_shapes), 2)
            evidence.write_text('tampered')
            with self.assertRaisesRegex(ValueError, 'hash'):
                module.render_report(data, root, root / 'invalid.docx')


if __name__ == '__main__':
    unittest.main(verbosity=2)
