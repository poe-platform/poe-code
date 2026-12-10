import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

for(const mode of ['large','folders','single-pass','record-failure','record-cancel','folder-permission','prefixes','failure','early','non-files','stat-permission','index-permission','index-corrupt','index-cancel','stat-cancel','entry-limit','byte-limit'])test('removal listing compacts on caller storage and retires iterators: '+mode,()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import ast,asyncio,contextlib,errno,json,os,stat,sys,types
from unittest.mock import patch
source,mode=json.load(sys.stdin)
class Name(str):
 live=0
 def __new__(cls,value):
  obj=super().__new__(cls,value);cls.live+=1;return obj
 def __del__(self):Name.live-=1
class Path:
 def __init__(self,value):self.value=value
 def __str__(self):return Name(self.value)
opened=[];checked=[];closed_records=[];actual=skipped=None
failures={'folder-permission':PermissionError('folder denied'),'record-failure':PermissionError('record denied'),'record-cancel':asyncio.CancelledError('record cancelled'),'failure':PermissionError('walk denied'),'index-permission':PermissionError('index denied'),'index-corrupt':ValueError('Invalid package name entry'),'index-cancel':asyncio.CancelledError('index cancelled'),'stat-cancel':asyncio.CancelledError('stat cancelled'),'entry-limit':OSError(errno.ENOSPC,'entry limit'),'byte-limit':OSError(errno.ENOSPC,'byte limit')}
failure=failures.get(mode)
class Names:
 def __init__(self,values=()):
  self.values={};self.closed=False;self.iterations=0;opened.append(self)
  for value in values:self.add(value)
 def add(self,value):
  if mode=='folder-permission' and value=='/site/a':raise failure
  if mode in ('entry-limit','byte-limit') and value=='/site/a/manual.txt':raise failure
  self.values[str(value)]=None
 def __contains__(self,value):
  if mode in ('index-permission','index-corrupt','index-cancel') and value=='/site/a/a.py':raise failure
  return value in self.values
 def __iter__(self):
  self.iterations+=1
  for value in self.values:yield Name(value)
 def ordered(self,key=None):
  for value in sorted(self.values,key=key):
   yield Name(value)
   assert Name.live<=16,('retained path list',Name.live)
 def close(self):self.closed=True
paths=['/site/a/__init__.py','/site/a/a.py','/site/a/cache.pyc','/site/a/sub/b.py','/site/b.txt','/site/pkg.dist-info/METADATA','/site/pkg.dist-info/RECORD']
if mode=='prefixes':paths=['/site/a/__init__.py','/site/a/!','/site/a/ ','/site/a/*','/site/a/sub/file.py','/site/ab/file.py','/site/ab/__init__.py','/site/deeper/branch/__init__.py','/site/deeper/branch/é','/site/deeper/branch/😀','/site/a*/literal.py']
if mode=='large':paths=['/site/file-'+str(i).zfill(5) for i in range(1024)]
def files(dist):
 try:
  for index,value in enumerate(paths):
   if mode in ('record-failure','record-cancel') and index==2:raise failure
   yield Path(value)
   assert Name.live<=16,('retained distribution paths',Name.live)
 finally:closed_records.append(True)
def walk(folder):
 if mode=='failure':raise failure
 if mode=='prefixes':
  yield folder,[],[os.path.basename(path) for path in paths if os.path.dirname(path)==folder]+['manual.txt']
  return
 if folder=='/site/a':yield '/site/a',[],['__init__.py','a.py','cache.pyc','manual.txt']+(['directory','broken-link','unreadable'] if mode=='non-files' else [])
 if folder=='/site/pkg.dist-info':yield folder,[],['METADATA','RECORD']
def file_stat(path):
 checked.append(str(path))
 if mode=='stat-cancel' and path=='/site/a/manual.txt':raise failure
 if mode=='stat-permission' and path=='/site/a/manual.txt':raise PermissionError('stat denied')
 if path.endswith('/broken-link'):raise FileNotFoundError(path)
 if path.endswith('/unreadable'):raise PermissionError(path)
 return types.SimpleNamespace(st_mode=stat.S_IFDIR if path.endswith('/directory') else stat.S_IFREG)
sys.modules['micropip._utils']=types.SimpleNamespace(get_files_in_distribution=files)
namespace={'_SafeNames':Names,'_safe_distribution_files':files,'_safe_walk_files':lambda folder:(os.path.join(directory,name) for directory,_,names in walk(folder) for name in names)}
tree=ast.parse(source);nodes=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='_safe_removal_listing']
exec(compile(ast.Module(body=nodes,type_ignores=[]),'<removal>','exec'),namespace)
try:
 with patch('os.walk',walk),patch('os.stat',file_stat):
  listing=namespace['_safe_removal_listing'](None)
  try:
   remove=next(listing)
   if mode=='early':
    assert next(remove)=='/site/a/*'
    listing.close()
    assert all(value.closed for value in opened)
    sys.exit(0)
   actual=[str(path) for path in remove]
   skip=next(listing);skipped=[str(path) for path in skip]
   assert next(listing,None) is None
  finally:listing.close()
except (Exception,asyncio.CancelledError) as error:
 assert error is failure,(mode,error)
else:
 assert failure is None,(mode,'backing or cancellation failure was bypassed')
 if mode=='prefixes':
  assert actual==sorted(['/site/a/!','/site/a/ ','/site/a/*','/site/ab/*','/site/deeper/branch/*','/site/deeper/branch/é','/site/deeper/branch/😀','/site/a*/literal.py']),actual
  assert skipped==['/site/a/manual.txt','/site/ab/manual.txt','/site/deeper/branch/manual.txt'],skipped
 else:
  assert actual==(paths if mode=='large' else ['/site/a/*','/site/b.txt','/site/pkg.dist-info/*'])
  assert skipped==([] if mode in ('large','stat-permission') else ['/site/a/manual.txt'])
 if mode=='single-pass':assert opened[0].iterations==0,('recorded files were re-read to collect folders',opened[0].iterations)
 if mode=='folders':assert checked==['/site/a/manual.txt'],('recorded files were statted again',checked)
assert closed_records==[True],('distribution iterator was not closed',closed_records)
assert opened and all(value.closed for value in opened)
`],{input:JSON.stringify([readFileSync(new URL('./package-program.py',import.meta.url),'utf8'),mode]),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
