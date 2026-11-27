"""Read only the current native session's automatically captured evidence index."""
from __future__ import annotations
import hashlib,json,os,re
from pathlib import Path

def evidence_index(args, *, session_id=None, **_):
    def fail(code):return json.dumps({'success':False,'error':code})
    if args:return fail('ASSESSMENT_EVIDENCE_NO_PARAMETERS')
    if not session_id:return fail('ASSESSMENT_NATIVE_SESSION_REQUIRED')
    home=Path(os.environ.get('HERMES_HOME') or Path.home()/'.hermes').resolve()
    base=(home/'assessment-evidence').resolve()
    root=(base/hashlib.sha256(str(session_id).encode()).hexdigest()[:24]).resolve()
    if not base.is_relative_to(home) or not root.is_relative_to(base):return fail('ASSESSMENT_EVIDENCE_INVALID')
    path=root/'index.json'
    if not path.is_file():return fail('ASSESSMENT_EVIDENCE_NOT_FOUND')
    try:
        if path.resolve().parent!=root:raise ValueError('Index escapes session')
        index=json.loads(path.read_text());entries=index['entries']
        if not entries:return fail('ASSESSMENT_EVIDENCE_NOT_FOUND')
        for entry in entries:
            if not re.fullmatch(r'[a-f0-9]{24}',entry['id']) or entry['filename']!=entry['id']+'.json':raise ValueError('Invalid record name')
            record_path=root/entry['filename']
            if record_path.resolve().parent!=root:raise ValueError('Record escapes session')
            raw=record_path.read_bytes()
            if hashlib.sha256(raw).hexdigest()!=entry['sha256']:raise ValueError('Changed record')
            record=json.loads(raw)
            if entry['source_run']!=str(session_id) or record['session_id']!=str(session_id):raise ValueError('Other session')
            for field in ['tool_name','tool_call_id']:
                if record[field]!=entry[field]:raise ValueError('Provenance mismatch')
            if record['captured_at_utc']!=entry['result_saved_at_utc']:raise ValueError('Time mismatch')
        return json.dumps({'success':True,'_assessment_evidence':{'root':str(root),'index':str(path),'source_run':str(session_id),'entries':entries},'new_queries':0},ensure_ascii=False)
    except (OSError,KeyError,ValueError,TypeError):return fail('ASSESSMENT_EVIDENCE_INVALID')

def register_evidence_index(ctx):
    ctx.register_tool(name='project_assessment_evidence',toolset='file',schema={'name':'project_assessment_evidence','description':'Read this native session evidence index without making new queries. No parameters.','parameters':{'type':'object','properties':{},'additionalProperties':False}},handler=evidence_index,description='读取当前原生会话的项目研判证据索引，不新增查询或费用。')
