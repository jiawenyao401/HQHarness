#!/usr/bin/env python3
"""Publish application-only images from a verified TEST instance and roll out a fixed fleet.

No docker commit, data cloning, OA writes, model calls, or production discovery.
Private recovery artifacts stay on the deployment host. See test-fleet.md.
"""
import argparse
import base64
import copy
import fcntl
import hashlib
import http.cookiejar
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

CODE_ROOTS = ['/app/.build', '/app/node_modules', '/app/packages', '/app/deploy/web',
              '/app/scripts', '/app/build', '/app/patches', '/app/package.json', '/app/package-lock.json',
              '/usr/local/bin/huaqing', '/usr/local/bin/huaqing-reception', '/usr/local/bin/huaqing-attachments']
APP_MANIFEST = r'''
import os,stat,json,hashlib
roots=json.loads(os.environ['FLEET_CODE_ROOTS']); result={}
def visit(p):
 try:s=os.lstat(p)
 except FileNotFoundError:return
 if stat.S_ISLNK(s.st_mode):result[p]={'link':os.readlink(p)}
 elif stat.S_ISDIR(s.st_mode):
  for x in sorted(os.listdir(p)):
   if x not in ['__pycache__','.cache','.git'] and not x.endswith('.pyc'):visit(p+'/'+x)
 elif stat.S_ISREG(s.st_mode):
  h=hashlib.sha256()
  with open(p,'rb') as f:
   for b in iter(lambda:f.read(1048576),b''):h.update(b)
  result[p]={'sha256':h.hexdigest(),'mode':stat.S_IMODE(s.st_mode),'bytes':s.st_size}
 else:raise RuntimeError('Unexpected application object')
for p in roots:visit(p)
print(json.dumps(result,sort_keys=True))
'''
USER_FINGERPRINT = r'''
import os,json,hashlib,stat
from pathlib import Path
cfg=Path(os.environ.get('HUAQING_CONFIG_HOME','/data/oa'))/'config.json'
d=json.loads(cfg.read_text());name=os.environ.get('HUAQING_PROFILE') or d['defaultProfile'];p=d['profiles'][name];c=d['connections'][p['connections']['oa']]
assert c['environment']=='test','Refusing non-TEST OA profile'
result={'oaEnvironment':c['environment'],'oaConfigSha256':hashlib.sha256(cfg.read_bytes()).hexdigest(),'files':{}}
for root in ['/run/secrets','/workspace','/data/harness/attachments']:
 for directory,dirs,files in os.walk(root,followlinks=False):
  for name in sorted(files):
   f=Path(directory)/name
   if f.is_symlink():result['files'][str(f)]={'link':os.readlink(f)};continue
   if not f.is_file():continue
   h=hashlib.sha256()
   with f.open('rb') as src:
    for b in iter(lambda:src.read(1048576),b''):h.update(b)
   meta=f.stat();result['files'][str(f)]={'sha256':h.hexdigest(),'mode':stat.S_IMODE(meta.st_mode),'uid':meta.st_uid,'gid':meta.st_gid}
print(json.dumps(result,sort_keys=True))
'''
REQUIRED_SKILLS = {'oa-reception-expense', 'oa-business-travel-application', 'oa-travel-reimbursement',
                   'oa-workflow-commuting-expense-reimbursement', 'project-assessment',
                   'investment-contract-review', 'document-drafting'}


def execute(args, input=None, timeout=600):
    p = subprocess.run(args, input=input, capture_output=True, timeout=timeout)
    if p.returncode:
        # Commands/configs can contain credentials; retain diagnostics privately, not on stdout.
        error=RuntimeError(f'{args[0]} {args[1] if len(args)>1 else ""} failed (exit {p.returncode})')
        error.private_output=p.stdout+p.stderr
        raise error
    return p.stdout


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def save(path, value):
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n'); tmp.chmod(0o600); tmp.replace(path)


def validate_inventory(inv):
    assert inv['schemaVersion'] == 1 and inv['targets'], 'Invalid fleet inventory'
    ids, containers = set(), set()
    for t in inv['targets']:
        assert re.fullmatch(r'[a-z][a-z0-9-]*', t['id']), 'Invalid account ID'
        assert t['id'] not in ids and t['container'] not in containers, 'Duplicate target'
        assert t['container'] == ('hqharness-web' if t['id'] == 'wwb' else 'dsh-test-' + t['id']), 'Not an explicit TEST container'
        assert t['imageFile'].endswith('.json') and Path(t['imageFile']).is_absolute(), 'Require an explicit JSON image config'
        assert re.fullmatch(r'https?://[^/]+/?', t['url']), 'Require an explicit service origin'
        ids.add(t['id']); containers.add(t['container'])
    assert inv['source'] in ids, 'Missing source account'


def signature(c):
    # All effective account-specific process and Docker settings must stay identical.
    cfg = copy.deepcopy(c['Config']); cfg.pop('Image', None); cfg.pop('Hostname', None)
    cfg.pop('Labels', None)
    cfg['Env'] = sorted(cfg.get('Env') or [])
    networks = {k: {'aliases': sorted(v.get('Aliases') or []), 'ipam': v.get('IPAMConfig')}
                for k, v in c['NetworkSettings']['Networks'].items()}
    # Generated container-ID DNS aliases change on recreation.
    for v in networks.values():
        v['aliases'] = [x for x in v['aliases'] if x not in [c['Id'], c['Id'][:12]]]
    host=copy.deepcopy(c['HostConfig']);host['Binds']=sorted(host.get('Binds') or [])
    return {'config': cfg, 'host': host, 'networks': networks}


def save_config(path,value):
    path=Path(path);assert not path.is_symlink(), 'Symlinked configs need review'
    old=path.stat();save(path,value);path.chmod(stat.S_IMODE(old.st_mode))
    if (path.stat().st_uid,path.stat().st_gid)!=(old.st_uid,old.st_gid):os.chown(path,old.st_uid,old.st_gid)


def update_image_config(path, image):
    path = Path(path); old = json.loads(path.read_text()); new = copy.deepcopy(old)
    assert 'harness' in new['services'], 'Missing harness service'
    new['services']['harness']['image'] = image
    save_config(path, new)
    return old


class Api:
    def __init__(self, container, url):
        logs = execute(['docker', 'logs', container]).decode(errors='replace')
        tokens = re.findall(r'dsh web: http://[^\s]+[?&]token=([^\s)]+)', logs)
        assert tokens, 'Missing startup authentication token'
        self.root = url.rstrip('/'); self.jar = http.cookiejar.CookieJar()
        self.client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        with self.client.open(self.root + '/?token=' + tokens[-1], timeout=20) as response:
            assert response.status == 200

    def rpc(self, method, request):
        req = urllib.request.Request(self.root + '/api/' + method,
            json.dumps({'type':'client-request','rpcId':'test-fleet-operator','method':method,
                        'payload':{'args':{('_request' if method=='session/list' else 'request'):request}}}).encode(), {'Content-Type':'application/json'})
        with self.client.open(req, timeout=40) as response:
            result = json.load(response)['result']
        assert result['ok'], 'Read-only query '+method+' failed: '+str(result.get('error',{}).get('code','unknown'))
        return result['value']

    def sessions(self):
        return self.rpc('session/list', {})['items']


class Fleet:
    def __init__(self, inv, state):
        validate_inventory(inv); self.inv = inv; self.state = Path(state).resolve()
        assert len(self.state.parts)>=4, 'Use a dedicated private state directory'
        self.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        assert stat.S_IMODE(self.state.stat().st_mode) & 0o077 == 0, 'State directory must be private'
        self.targets = {t['id']:t for t in inv['targets']}

    def inspect(self, name):
        return json.loads(execute(['docker','inspect',name]))[0]

    def manifest(self, name, image=False):
        env = ['-e', 'FLEET_CODE_ROOTS=' + json.dumps(CODE_ROOTS)]
        args = ['docker','run','--rm',*env,'--entrypoint','python3',name,'-c',APP_MANIFEST] if image else ['docker','exec',*env,name,'python3','-c',APP_MANIFEST]
        return json.loads(execute(args))

    def fingerprint(self, name):
        return json.loads(execute(['docker','exec',name,'python3','-c',USER_FINGERPRINT]))

    def api(self, t):
        return Api(t['container'], t['url'])

    def preflight(self, t, allow_active=False):
        c = self.inspect(t['container']); assert c['State']['Running'], 'Target not running'
        labels = c['Config']['Labels']; assert labels['com.docker.compose.service'] == 'harness'
        assert t['imageFile'] in labels['com.docker.compose.project.config_files'].split(','), 'Image config not used by target'
        effective=json.loads(execute([*self.compose(c),'config','--format','json']))
        assert not effective['services']['harness'].get('depends_on'), 'Dependencies need a reviewed deployment strategy'
        assert any(m['Destination']=='/data' for m in c['Mounts']), 'Persistent /data is required'
        for m in c['Mounts']: assert m['Type']=='bind', 'Only reviewed bind-mounted fleet instances are supported'
        self.fingerprint(t['container'])
        sessions = self.api(t).sessions(); assert allow_active or not any(x['running'] for x in sessions), t['name']+' has an active turn; retry when idle'
        return c, sessions

    def compose(self, c):
        labels = c['Config']['Labels']; args = ['docker','compose','-p',labels['com.docker.compose.project']]
        for p in labels['com.docker.compose.project.config_files'].split(','): args += ['-f',p]
        return args

    def plan(self):
        results=[]
        for t in self.inv['targets']:
            c, sessions=self.preflight(t,allow_active=True)
            results.append({'id':t['id'],'name':t['name'],'container':t['container'],'url':t['url'],
                            'currentImageId':c['Image'],'sessions':len(sessions),'activeTurns':sum(x['running'] for x in sessions),'oaEnvironment':'test'})
        return {'source':self.inv['source'],'targets':results}

    def capture_image(self, t, tag, base, folder):
        # Only application paths enter the image. Mounted data, credentials, home and /tmp do not.
        source = self.manifest(t['container']); source_hash=digest(source)
        try:
            found = self.inspect(tag)
        except RuntimeError:
            found = None
        if found:
            assert found['Config'].get('Labels',{}).get('org.huaqing.fleet.manifest')==source_hash, 'Image tag already has different content'
            assert self.manifest(found['Id'], image=True)==source, 'Existing image differs from source'
            guard="import os; roots=['/data','/workspace','/run/secrets','/home/node/.config','/home/node/.local/share']; assert not any(files for root in roots for _,_,files in os.walk(root)), 'Template contains private state'"
            execute(['docker','run','--rm','--entrypoint','python3',found['Id'],'-c',guard])
            return {'image':tag,'imageId':found['Id'],'manifestHash':source_hash}
        base_info=self.inspect(base)
        for env in base_info['Config'].get('Env',[]):
            key,_,value=env.partition('=')
            assert not (value and re.search(r'(TOKEN|PASSWORD|SECRET|API_KEY|APP_KEY)$',key) and not value.startswith('/')), 'Base image contains embedded credentials'
        private_guard="import os; roots=['/data','/workspace','/run/secrets','/home/node/.config','/home/node/.local/share']; assert not any(files for root in roots for _,_,files in os.walk(root)), 'Base image contains private state'"
        execute(['docker','run','--rm','--entrypoint','python3',base_info['Id'],'-c',private_guard])
        base_manifest=self.manifest(base_info['Id'],image=True)
        folder.mkdir(parents=True,exist_ok=True)
        removed=sorted(set(base_manifest)-set(source)); changed=[p for p in source if source[p]!=base_manifest.get(p)]
        for p in changed:
            assert 'sha256' in source[p], 'Changed symlinks need explicit review'
            assert not re.search(r'(^|/)(\.env[^/]*|secrets|credentials)(/|$)',p,re.I), 'Refuse private files in template'
            dst=folder/'overlay'/p.lstrip('/');dst.parent.mkdir(parents=True,exist_ok=True)
            execute(['docker','cp',t['container']+':'+p,str(dst)])
        base_tag='hqharness-web:0.0.0-fleet-base.'+base_info['Id'].split(':')[-1]
        execute(['docker','tag',base_info['Id'],base_tag])
        lines=['FROM '+base_tag,'LABEL org.huaqing.fleet.manifest="'+source_hash+'"',
               'LABEL org.huaqing.fleet.source="'+t['id']+'"']
        if changed:
            overlay = folder/'overlay'
            # The operator uses umask 077. Docker COPY would otherwise make merged
            # application directories inaccessible to the unprivileged runtime.
            for directory in [overlay, *(p for p in overlay.rglob('*') if p.is_dir())]:
                directory.chmod(0o755)
            for path in changed:
                (overlay/path.lstrip('/')).chmod(source[path]['mode'])
            lines.append('COPY overlay/ /')
        if removed:lines += ['USER root','RUN rm -f -- '+' '.join(shlex.quote(x) for x in removed)]
        if removed:lines.append('USER '+(base_info['Config'].get('User') or 'root'))
        (folder/'Dockerfile').write_text('\n'.join(lines)+'\n')
        execute(['docker','build','-t',tag,str(folder)])
        built=self.inspect(tag);assert self.manifest(built['Id'],image=True)==source, 'Template does not match source application'
        save(folder/'manifest.json',source)
        return {'image':tag,'imageId':built['Id'],'manifestHash':source_hash,'overlayFiles':len(changed)}

    def capture(self, tag):
        assert re.fullmatch(r'[a-z0-9./_-]+:[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9._-]+',tag), 'Use a versioned candidate tag'
        t=self.targets[self.inv['source']];self.preflight(t,allow_active=True)
        base=json.loads(Path(t['imageFile']).read_text())['services']['harness']['image']
        info=self.capture_image(t,tag,base,self.state/'images'/tag.replace('/','_').replace(':','_'))
        save(self.state/'candidate.json',info);return info

    def select_image(self, tag, expected_id):
        assert tag and re.fullmatch(r'hqharness-web:[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9._-]+', tag), 'Require a versioned DSH application tag'
        assert expected_id and re.fullmatch(r'sha256:[a-f0-9]{64}', expected_id), 'Require the full reviewed image ID'
        image = self.inspect(tag)
        assert image['Id'] == expected_id, 'Candidate image ID changed'
        environment = dict(entry.split('=', 1) for entry in image['Config'].get('Env', []))
        assert environment.get('HUAQING_PROFILE') == 'oa-test', 'Candidate must default to the OA TEST profile'
        for key, value in environment.items():
            assert not (value and re.search(r'(TOKEN|PASSWORD|SECRET|API_KEY|APP_KEY)$', key) and not value.startswith('/')), 'Embedded credential in candidate'
        check = "import os; roots=['/data','/workspace','/run/secrets','/home/node/.config','/home/node/.local/share']; assert not any(files for root in roots for _,_,files in os.walk(root))"
        execute(['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'python3', expected_id, '-c', check])
        candidate = {'image':tag, 'imageId':expected_id, 'manifestHash':digest(self.manifest(expected_id, image=True))}
        save(self.state/'candidate.json', candidate)
        return candidate

    def snapshot_unrelated(self):
        names={t['container'] for t in self.inv['targets']}
        rows=execute(['docker','ps','-a','--format','{{json .}}']).decode().splitlines()
        return {d['Names']:{'id':d['ID'],'image':d['Image']} for d in map(json.loads,rows) if d['Names'] not in names}

    def verify(self, t, candidate, before=None):
        c=self.inspect(t['container']);assert c['State']['Running'];assert c['Image']==candidate['imageId'], 'Unexpected running image'
        assert digest(self.manifest(t['container']))==candidate['manifestHash'], 'Runtime application drift'
        pinned=json.loads(Path(t['imageFile']).read_text())['services']['harness']['image']
        assert self.inspect(pinned)['Id']==candidate['imageId'], 'Rebuild image drift'
        api=self.api(t);sessions=api.sessions()
        fp=self.fingerprint(t['container'])
        if before:
            assert signature(c)==signature(before['inspect']), 'Account Docker configuration changed'
            assert fp==before['fingerprint'], 'Account files, secrets or OA configuration changed'
            assert set(before['sessionIds']) <= {s['sessionId'] for s in sessions}, 'Existing sessions missing'
        expected_skills=set(self.inv.get('requiredSkills',REQUIRED_SKILLS))
        skills=set()
        if sessions:
            skills={s['name'] for s in api.rpc('skills/list',{'sessionId':sessions[0]['sessionId']})['skills']}
            assert expected_skills<=skills, 'Missing expert skills'
        try:
            urllib.request.urlopen(t['url'].rstrip('/')+'/api/session/list',data=b'{}',timeout=10)
            raise AssertionError('Anonymous API request accepted')
        except urllib.error.HTTPError as error:assert error.code==401
        return {'id':t['id'],'name':t['name'],'url':t['url'],'imageId':c['Image'],'manifestMatches':True,
                'sessionCount':len(sessions),'requiredSkills':len(expected_skills & skills),
                'accountStatePreserved':bool(before),'anonymousApi':401}

    def backup(self, t, c, sessions, folder):
        folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        recovery=self.capture_image(t,'hqharness-web:0.0.0-rollback.'+folder.parent.name+'.'+t['id'],c['Image'],folder/'image')
        before={'inspect':c,'sessionIds':[s['sessionId'] for s in sessions],
                'fingerprint':self.fingerprint(t['container']),'imageConfig':json.loads(Path(t['imageFile']).read_text()),
                'recovery':recovery}
        save(folder/'before.private.json',before)
        return before

    def stop_and_archive(self, t, folder):
        assert not any(x['running'] for x in self.api(t).sessions()), 'Active turn started; retry later'
        execute(['docker','stop','--time','60',t['container']])
        for name,path in [('home','/home/node'),('tmp','/tmp')]:
            data=execute(['docker','cp','-a',t['container']+':'+path,'-']);(folder/(name+'.tar')).write_bytes(data)
        c=self.inspect(t['container'])
        for index,m in enumerate(c['Mounts']):
            execute(['tar','-czf',str(folder/('mount-'+str(index)+'.tgz')),'-C',m['Source'],'.'])

    def replace(self, t, c, image, folder):
        update_image_config(t['imageFile'],image)
        execute([*self.compose(c),'create','--force-recreate','--pull','never','harness'])
        for name,dest in [('home','/home'),('tmp','/')]:
            execute(['docker','cp','-a','-',t['container']+':'+dest],input=(folder/(name+'.tar')).read_bytes())
        execute([*self.compose(c),'start','harness'])

    def wait_verify(self,t,candidate,before):
        last=None
        for _ in range(24):
            state=self.inspect(t['container'])['State']
            if state['Status'] in ['exited','dead']:raise RuntimeError('Target process exited during startup')
            try:
                self.api(t).sessions()
                break
            except (OSError,AssertionError,RuntimeError,urllib.error.URLError) as error:
                last=error;time.sleep(2)
        else:raise RuntimeError('Service readiness failed: '+type(last).__name__+': '+str(last))
        # Application/configuration mismatches are deterministic and must trigger immediate recovery.
        return self.verify(t,candidate,before)

    def deploy(self, candidate, selected=None):
        assert self.inspect(candidate['image'])['Id']==candidate['imageId'], 'Candidate tag moved'
        targets=[t for t in self.inv['targets'] if not selected or t['id'] in selected]
        assert targets and (not selected or set(selected)<={t['id'] for t in targets}), 'Unknown target'
        # All targets must pass read-only preflight before the first stop.
        pre={t['id']:self.preflight(t) for t in targets};unrelated=self.snapshot_unrelated()
        run=self.state/'runs'/datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ');run.mkdir(parents=True,mode=0o700)
        save(run/'inventory.json',self.inv);save(run/'candidate.json',candidate);results=[]
        for t in targets:
            folder=run/t['id'];c,sessions=pre[t['id']]
            pinned=json.loads(Path(t['imageFile']).read_text())['services']['harness']['image']
            if c['Image']==candidate['imageId'] and self.inspect(pinned)['Id']==candidate['imageId'] and digest(self.manifest(t['container']))==candidate['manifestHash']:
                result=self.verify(t,candidate);result['unchanged']=True;results.append(result);continue
            before=self.backup(t,c,sessions,folder)
            try:
                self.stop_and_archive(t,folder)
                assert self.inspect(candidate['image'])['Id']==candidate['imageId'], 'Candidate tag moved'
                self.replace(t,c,candidate['imageId'],folder)
                result=self.wait_verify(t,candidate,before);result['unchanged']=False;results.append(result)
            except Exception:
                try:
                    logs=execute(['docker','logs','--tail','200',t['container']]);(folder/'failure.private.log').write_bytes(logs)
                except RuntimeError as log_error:
                    save(folder/'log-capture-error.json',{'error':str(log_error)})
                # If only stop/archive failed, restart the existing container. Otherwise restore its own code/config.
                try:current=self.inspect(t['container'])
                except RuntimeError:current=None
                if current and current['Id']==c['Id']:
                    save_config(t['imageFile'],before['imageConfig'])
                    execute(['docker','start',t['container']])
                else:
                    self.replace(t,c,before['recovery']['imageId'],folder)
                    restored=copy.deepcopy(before['imageConfig']);restored['services']['harness']['image']=before['recovery']['imageId']
                    save_config(t['imageFile'],restored)
                    self.wait_verify(t,before['recovery'],before)
                save(run/'result.json',{'status':'failed-rolled-back','failedTarget':t['id'],'results':results})
                raise
            save(run/'result.json',{'status':'running','results':results})
            print(json.dumps({'deployed':t['id'],'url':t['url'],'preserved':True}),flush=True)
        assert self.snapshot_unrelated()==unrelated,'A non-target container changed during deployment'
        result={'status':'complete','run':str(run),'candidate':candidate,'results':results,'nonTargetsUnchanged':True}
        save(run/'result.json',result);save(self.state/'latest-run.json',{'run':str(run)});return result

    def rollback(self, run, selected):
        folder=Path(run).resolve();assert folder.is_relative_to((self.state/'runs').resolve()), 'Run is outside managed state'
        targets=[self.targets[x] for x in selected] if selected else list(reversed(self.inv['targets']))
        results=[]
        for t in targets:
            path=folder/t['id']/'before.private.json'
            if not path.exists():continue
            before=json.loads(path.read_text());current,sessions=self.preflight(t)
            current_state={'inspect':current,'sessionIds':[s['sessionId'] for s in sessions],'fingerprint':self.fingerprint(t['container'])}
            # Keep current user data; recover only that account's prior image and ephemeral home/tmp.
            temp=folder/t['id']/'rollback-current';temp.mkdir(exist_ok=True,mode=0o700)
            self.stop_and_archive(t,temp)
            self.replace(t,current,before['recovery']['imageId'],temp)
            result=self.wait_verify(t,before['recovery'],current_state);result['restoredOwnImage']=True;results.append(result)
        return {'status':'rolled-back','results':results}


def parser():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('action',choices=['plan','capture','select','deploy','verify','rollback'])
    p.add_argument('--inventory',default=str(Path(__file__).with_name('test-fleet.inventory.json')))
    p.add_argument('--inventory-json',help=argparse.SUPPRESS)
    p.add_argument('--state-root',default='/data/agentos-ws00-deployments/test-fleet-operator')
    p.add_argument('--image-id', help='Full reviewed Docker image ID for select');p.add_argument('--image');p.add_argument('--only',help='Comma-separated inventory IDs')
    p.add_argument('--run',help='Managed deployment run to roll back')
    p.add_argument('--host',help='SSH alias or user@host; omit when already on deployment host')
    p.add_argument('--ssh-port',type=int);p.add_argument('--ssh-key');p.add_argument('--ssh-host-key-alias');return p


def main():
    os.umask(0o077);args=parser().parse_args()
    inv=json.loads(base64.b64decode(args.inventory_json)) if args.inventory_json else json.loads(Path(args.inventory).read_text())
    validate_inventory(inv)
    if args.only:assert set(args.only.split(','))<={t['id'] for t in inv['targets']}, 'Unknown selected account'
    if args.host:
        remote=['sudo','-n','python3','-',args.action,'--inventory-json',base64.b64encode(json.dumps(inv).encode()).decode(),'--state-root',args.state_root]
        for flag,value in [('--image-id',args.image_id),('--image',args.image),('--only',args.only),('--run',args.run)]:
            if value:remote += [flag,value]
        ssh=['ssh','-o','BatchMode=yes','-o','ControlMaster=no','-o','ControlPath=none']
        if args.ssh_port:ssh += ['-p',str(args.ssh_port)]
        if args.ssh_key:ssh += ['-i',os.path.expanduser(args.ssh_key)]
        if args.ssh_host_key_alias:ssh += ['-o','HostKeyAlias='+args.ssh_host_key_alias]
        result=subprocess.run(ssh+[args.host,shlex.join(remote)],input=Path(__file__).read_bytes())
        raise SystemExit(result.returncode)
    fleet=Fleet(inv,args.state_root)
    with (fleet.state/'.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if args.action=='plan':result=fleet.plan()
        elif args.action=='capture':
            assert args.image,'capture requires --image';result=fleet.capture(args.image)
        elif args.action=='select':result=fleet.select_image(args.image,args.image_id)
        elif args.action=='rollback':
            assert args.run,'rollback requires --run';result=fleet.rollback(args.run,args.only.split(',') if args.only else None)
        else:
            candidate=json.loads((fleet.state/'candidate.json').read_text())
            if args.image:assert fleet.inspect(args.image)['Id']==candidate['imageId'],'Use capture to select a new candidate'
            if args.action=='deploy':result=fleet.deploy(candidate,args.only.split(',') if args.only else None)
            else:result={'results':[fleet.verify(t,candidate) for t in inv['targets'] if not args.only or t['id'] in args.only.split(',')]}
    print(json.dumps(result,ensure_ascii=False,indent=2))


if __name__=='__main__':
    try:main()
    except (AssertionError,RuntimeError,OSError,subprocess.TimeoutExpired) as error:
        if hasattr(error,'private_output'):
            try:
                out=Path(parser().parse_args().state_root)/'last-error.private.log';out.parent.mkdir(parents=True,exist_ok=True,mode=0o700);out.write_bytes(error.private_output);out.chmod(0o600)
            except OSError:pass
        print(json.dumps({'ok':False,'error':str(error) or type(error).__name__}),file=sys.stderr);raise SystemExit(1)
