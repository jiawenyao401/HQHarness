"""Read-only service checks plus an empty test conversation; never writes to OA."""
import argparse
import http.cookiejar
import io
import json
import re
import subprocess
import urllib.error
import urllib.parse
import urllib.request
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--container', required=True)
parser.add_argument('--url', required=True)
args = parser.parse_args()
logs = subprocess.check_output(['docker', 'logs', args.container], stderr=subprocess.STDOUT, text=True)
tokens = re.findall(r'dsh web: http://[^\s]+[?&]token=([^\s)]+)', logs)
if not tokens:
    raise RuntimeError('No authenticated startup URL found')
jar = http.cookiejar.CookieJar()
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
root = args.url.rstrip('/')
with client.open(root + '/?token=' + tokens[-1], timeout=20) as response:
    assert response.status == 200

def rpc(method, request):
    body = json.dumps({'type': 'client-request', 'rpcId': 'deployment-smoke', 'method': method,
                       'payload': {'args': {'request': request}}}).encode()
    req = urllib.request.Request(root + '/api/' + method, body, {'Content-Type': 'application/json'})
    with client.open(req, timeout=30) as response:
        result = json.load(response)['result']
    assert result['ok'], str(result)
    return result['value']

session = rpc('session/create', {})['sessionId']
skills = rpc('skills/list', {'sessionId': session})['skills']
assert {'oa-travel-reimbursement', 'oa-workflow-travel-expense-reimbursement',
        'offline-document-parser', 'offline-archive-extractor'} <= {skill['name'] for skill in skills}
sample = io.BytesIO()
with zipfile.ZipFile(sample, 'w') as ofd:
    ofd.writestr('OFD.xml', '<OFD><DocBody><DocRoot>Doc.xml</DocRoot></DocBody></OFD>')
    ofd.writestr('Doc.xml', '<Document><Pages><Page ID="1" BaseLoc="Page.xml"/></Pages></Document>')
    ofd.writestr('Page.xml', '<Page><Content><Layer><TextObject><TextCode>Sample</TextCode></TextObject></Layer></Content></Page>')
query = urllib.parse.urlencode({'sessionId': session, 'name': '测试附件.OFD'})
request = urllib.request.Request(root + '/api/session/uploadFileBinary?' + query, sample.getvalue(),
                                 {'Content-Type': 'application/octet-stream'})
with client.open(request, timeout=20) as response:
    upload = json.load(response)
assert upload['ok'] and upload['value']['receiptId']
assert upload['value']['file']['name'] == '测试附件.OFD'
assert upload['value']['file']['bytes'] == len(sample.getvalue())
projection = rpc('session/projections', {'sessionId': session})
assert projection['values']['permissions']['currentValue'] == 'autonomous'
try:
    urllib.request.urlopen(urllib.request.Request(root + '/api/session/create', b'{}',
        {'Content-Type': 'application/json'}), timeout=10)
    raise AssertionError('Unauthenticated API request was accepted')
except urllib.error.HTTPError as error:
    assert error.code == 401, error.code
print(json.dumps({'ready': True, 'sessionId': session, 'travelSkill': True, 'offlineSkills': True, 'ofdUpload': True,
    'permission': 'autonomous', 'unauthenticatedApi': 401}, ensure_ascii=False))
