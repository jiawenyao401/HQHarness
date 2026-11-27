import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('test_fleet',ROOT/'deploy/web/test_fleet.py')
fleet=importlib.util.module_from_spec(spec);spec.loader.exec_module(fleet)
INV=json.loads((ROOT/'deploy/web/test-fleet.inventory.json').read_text())

class FleetOperatorTests(unittest.TestCase):
    def test_inventory_rejects_production_and_duplicate_accounts(self):
        for mutation in ['prod','duplicate']:
            inv=copy.deepcopy(INV)
            if mutation=='prod':inv['targets'][1]['container']='dsh-prod-chailishen'
            else:inv['targets'].append(copy.deepcopy(inv['targets'][0]))
            with self.assertRaises(AssertionError):fleet.validate_inventory(inv)

    def test_image_update_preserves_individual_credentials_sidecars_and_ports(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)/'compose.json'
            original={'services':{'harness':{'image':'old','environment':{'OA_PROFILE':'personal'},'ports':['18120:3080'],'volumes':['/private:/run/secrets:ro']},'legal':{'image':'separate-sidecar'}}}
            p.write_text(json.dumps(original));observed=fleet.update_image_config(p,'sha256:new')
            self.assertEqual(observed,original)
            changed=json.loads(p.read_text());changed['services']['harness']['image']='old'
            self.assertEqual(changed,original);self.assertEqual(p.stat().st_mode & 0o777,0o644)

    def test_effective_configuration_detects_credential_and_mount_changes(self):
        a={'Id':'a'*64,'Config':{'Image':'old','Hostname':'old','Labels':{},'Env':['KEY_FILE=/run/secrets/a','PORT=3080']},'HostConfig':{'Binds':['/one:/data']},'NetworkSettings':{'Networks':{'default':{'Aliases':['a'*12,'harness'],'IPAMConfig':None}}}}
        b=copy.deepcopy(a);b['Id']='b'*64;b['Config']['Image']='new';b['Config']['Hostname']='new';b['Config']['Env'].reverse();b['NetworkSettings']['Networks']['default']['Aliases']=['b'*12,'harness']
        self.assertEqual(fleet.signature(a),fleet.signature(b))
        b['Config']['Env'][0]='KEY_FILE=/run/secrets/other'
        self.assertNotEqual(fleet.signature(a),fleet.signature(b))
        b=copy.deepcopy(a);b['HostConfig']['Binds']=['/another-user:/data']
        self.assertNotEqual(fleet.signature(a),fleet.signature(b))

    def test_existing_candidate_tag_cannot_be_replaced_with_different_source(self):
        with tempfile.TemporaryDirectory() as temp:
            f=fleet.Fleet(INV,Path(temp)/'state')
            with patch.object(f,'manifest',return_value={'/app/source':{'sha256':'new'}}),patch.object(f,'inspect',return_value={'Config':{'Labels':{'org.huaqing.fleet.manifest':'old'}}}):
                with self.assertRaisesRegex(AssertionError,'different content'):
                    f.capture_image(INV['targets'][0],'immutable:0.1.0-test.1','base',Path(temp)/'image')

    def test_select_rejects_production_profile_before_saving_candidate(self):
        with tempfile.TemporaryDirectory() as temp:
            operator = fleet.Fleet(INV,Path(temp)/'state')
            image_id = 'sha256:' + 'a' * 64
            image = {'Id':image_id,'Config':{'Env':['HUAQING_PROFILE=oa-prod']}}
            with patch.object(operator,'inspect',return_value=image), self.assertRaisesRegex(AssertionError,'OA TEST'):
                operator.select_image('hqharness-web:0.1.1-test.1',image_id)
            self.assertFalse((Path(temp)/'state'/'candidate.json').exists())

    def test_authorized_session_list_uses_actual_wire_argument(self):
        bodies=[]
        class Response:
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self):return b'{"result":{"ok":true,"value":{"items":[]}}}'
        class Client:
            def open(self,request,**kwargs):bodies.append(json.loads(request.data));return Response()
        api=object.__new__(fleet.Api);api.root='http://example.test';api.client=Client()
        self.assertEqual(api.sessions(),[])
        self.assertEqual(bodies[0]['payload']['args'],{'_request':{}})

    def test_image_capture_scope_excludes_user_state(self):
        self.assertTrue(all(not p.startswith(('/data','/run/secrets','/home/node','/tmp')) for p in fleet.CODE_ROOTS))
        self.assertIn('/app/node_modules',fleet.CODE_ROOTS)

if __name__=='__main__':unittest.main()
