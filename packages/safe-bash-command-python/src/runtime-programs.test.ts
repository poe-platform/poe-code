import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import * as source from './runtime-scripts.js';
import {loadPythonRuntimePrograms} from './runtime-programs.js';

test('packed runtime bootstrap preserves every Python program exactly', async()=>{
 const [first,second]=await Promise.all([loadPythonRuntimePrograms(),loadPythonRuntimePrograms()]);
 assert.deepEqual(first,{...source,pythonMetadataDiscovery:readFileSync(new URL('./metadata-discovery.py',import.meta.url),'utf8')});
 assert.equal(first,second);
});

test('runtime relocation keeps installation prefixes and site directories with bundled libraries',()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import json,sys,site,types,tempfile
from unittest.mock import patch
program=json.load(sys.stdin)
tempfile.tempdir='/bootstrap/tmp'
sys.prefix=sys.exec_prefix=sys.base_prefix=sys.base_exec_prefix='/'
site.PREFIXES=['/','/']
fixture=types.ModuleType('bundled_fixture')
fixture.__file__='/lib/example.py'
sys.modules[fixture.__name__]=fixture
caller=types.ModuleType('caller_fixture')
caller.__file__='/work/example.py'
sys.modules[caller.__name__]=caller
exec(program,{'_safe_runtime_mount':'/.runtime'})
assert sys.prefix==sys.exec_prefix==sys.base_prefix==sys.base_exec_prefix=='/.runtime'
assert site.PREFIXES==['/.runtime','/.runtime']
assert all(path.startswith('/.runtime/') for path in site.getsitepackages())
assert fixture.__file__=='/.runtime/lib/example.py'
assert caller.__file__=='/work/example.py'
with patch.object(tempfile,'_get_default_tempdir',return_value='/caller/tmp') as discover:
 assert tempfile.gettempdir()=='/caller/tmp'
 discover.assert_called_once_with()
`],{input:JSON.stringify(source.pythonRuntimeRelocation),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);
 assert.equal(result.status,0,result.stdout+result.stderr);
});

test('runtime relocation updates pre-imported installation schemes',()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import json,sys,importlib
program=json.load(sys.stdin)
sys.prefix=sys.exec_prefix=sys.base_prefix=sys.base_exec_prefix='/'
import sysconfig
importlib.reload(sysconfig)
# The pinned 3.14 runtime refreshes initialized config vars when prefixes change.
# Earlier host Python versions only exercise the pre-imported, cold scheme.
if sys.version_info >= (3, 14):
 sysconfig.get_paths()
exec(program,{'_safe_runtime_mount':'/.runtime'})
paths=sysconfig.get_paths()
assert all(paths[key].startswith('/.runtime/') for key in ('stdlib','include','platinclude')),paths
`],{input:JSON.stringify(source.pythonRuntimeRelocation),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);
 assert.equal(result.status,0,result.stdout+result.stderr);
});
