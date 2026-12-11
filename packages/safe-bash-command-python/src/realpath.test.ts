import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {pythonRealPaths} from './runtime-scripts.js';

for (const mode of ['existing','missing','links','permission','cancel','paths','freshness']) test('canonical Python realpath preserves native resolution: '+mode,()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import asyncio,contextlib,errno,json,os,pathlib,stat,sys,types
from unittest.mock import patch
program,mode=json.load(sys.stdin)
native=os.path.realpath
nodes={'/':('dir',None),'/work':('dir',None),'/work/a':('file',None),'/work/b':('file',None),'/work/dir':('dir',None),'/work/dir/file':('file',None),'/work/link':('link','dir/file'),'/work/absolute':('link','/work/a'),'/work/loop-a':('link','loop-b'),'/work/loop-b':('link','loop-a'),'/runtime':('dir',None),'/runtime/lib':('dir',None),'/runtime/lib/module.py':('file',None)}
denied=PermissionError(errno.EACCES,'denied','/denied')
cancelled=asyncio.CancelledError('cancel canonical resolution')
native_calls=[];bridge_calls=[]
def metadata(path):
 path=os.path.abspath(os.fsdecode(path))
 if path=='/denied' or path.startswith('/denied/'):raise denied
 if path=='/cancel' or path.startswith('/cancel/'):raise cancelled
 item=nodes.get(path)
 if item is None:raise FileNotFoundError(errno.ENOENT,'missing',path)
 return types.SimpleNamespace(st_mode={'dir':stat.S_IFDIR,'file':stat.S_IFREG,'link':stat.S_IFLNK}[item[0]])
def readlink(path):
 original=path;path=os.path.abspath(os.fsdecode(path))
 if path not in nodes or nodes[path][0]!='link':raise OSError(errno.EINVAL,'not a link',path)
 value=nodes[path][1]
 return os.fsencode(value) if isinstance(original,bytes) else value
def canonical(path):
 bridge_calls.append(path)
 try:return json.dumps({'value':native(path,strict=True)})
 except OSError as error:return json.dumps({'errno':error.errno})
def delegated(filename,*,strict=False):
 native_calls.append((filename,strict))
 return native(filename,strict=strict)
def captured(function,filename,strict):
 try:return ('value',function(filename,strict=strict))
 except BaseException as error:return ('error',type(error),getattr(error,'errno',None),str(error),error is denied,error is cancelled)
namespace={'os':os,'json':json,'errno':errno,'_safe_runtime_mount':'/runtime','_safe_realpath_projection':canonical}
with contextlib.ExitStack() as lifetime:
 for target,value in [('os.lstat',metadata),('os.readlink',readlink),('os.getcwd',lambda:'/work'),('os.getcwdb',lambda:b'/work'),('os.path.realpath',delegated)]:
  lifetime.enter_context(patch(target,value))
 exec(program,namespace)
 resolve=os.path.realpath
 cases={
  'existing':['a','dir/file','/work/link','/work/absolute','/','//work/a','/work/dir/../a'],
  'missing':['missing','missing/../a','/work/missing/child','/work/dir/../../missing','/work/a/../b'],
  'links':['loop-a','loop-a/child','link/../b','absolute/child'],
  'permission':['/denied','/denied/child','/denied/../work/a'],
  'cancel':['/cancel','/cancel/child'],
  'paths':['',b'a',b'/work/link',b'/work/\xff','/work/\udcff','/runtime/lib/module.py','/work/é'],
 }
 if mode=='freshness':
  assert resolve('/work/link')=='/work/dir/file'
  nodes['/work/link']=('link','b')
  assert resolve('/work/link')=='/work/b'
  assert bridge_calls==['/work/link','/work/link'],('canonical authority was not refreshed',bridge_calls)
 else:
  for filename in cases[mode]:
   for strict in [False,True]:
    expected=captured(native,filename,strict)
    native_calls.clear();bridge_calls.clear()
    actual=captured(resolve,filename,strict)
    assert actual==expected,(filename,strict,expected,actual)
    if mode=='existing':
     assert bridge_calls==[os.fsdecode(filename)],('canonical operation not used',bridge_calls)
     assert not native_calls,('resolved path was traversed again',native_calls)
    if mode=='cancel':assert actual[-1],('cancellation identity changed',actual)
  if mode=='paths':
   class Path:
    calls=0
    def __fspath__(self):self.calls+=1;return '/work/a'
   value=Path();assert resolve(value)=='/work/a' and value.calls==1
   class Strict:
    def __bool__(self):raise RuntimeError('strict evaluated')
   strict=Strict()
   assert captured(resolve,'/work/a',strict)==captured(native,'/work/a',strict)
   for strict in [None,0,1,getattr(os.path,'ALLOW_MISSING',False)]:
    assert captured(resolve,'/work/a',strict)==captured(native,'/work/a',strict)
   for filename in ['a','missing/../a','loop-a','/denied/child','/']:
    for strict in [False,True]:
     with patch('os.path.realpath',native):
      expected=captured(lambda value,strict:pathlib.Path(value).resolve(strict=strict),filename,strict)
     actual=captured(lambda value,strict:pathlib.Path(value).resolve(strict=strict),filename,strict)
     assert actual==expected,(filename,strict,expected,actual)
`],{input:JSON.stringify([pythonRealPaths,mode]),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);
 assert.equal(result.status,0,result.stdout+result.stderr);
});
