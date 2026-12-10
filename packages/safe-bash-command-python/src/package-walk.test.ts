import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

for(const mode of ['large','nested','open-error','read-error','stat-error','early','storage-error','spool-read-error','symlink-change'])test('removal discovery matches native walk with caller-backed entries: '+mode,()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import ast,io,json,os,sys,tempfile,types
from unittest.mock import patch
source,mode=json.load(sys.stdin)
tracking=False;handles=0;peak=0;stores=[];spools=[];changed=False
class Name(str):
 live=0
 def __new__(cls,value):
  obj=super().__new__(cls,value);cls.live+=1;return obj
 def __del__(self):Name.live-=1
class Values:
 def __init__(self):self.values={};self.closed=False;stores.append(self)
 def close(self):self.closed=True
 def put(self,key,value):self.values[key]=str(value)
 def get(self,key):return self.values[key]
 def __len__(self):return len(self.values)
class Spool(io.StringIO):
 def readline(self,*args):
  if tracking and mode=='spool-read-error':raise PermissionError('storage denied')
  return super().readline(*args)
 def write(self,value):
  assert len(value)<=98307,('unbounded spool write',len(value))
  if tracking and mode=='storage-error':raise PermissionError('storage denied')
  return super().write(value)
def spool(**kwargs):
 assert kwargs['dir']=='/caller'
 value=Spool();spools.append(value);return value
class Entry:
 def __init__(self,name,directory=False):self.value=name;self.directory=directory
 @property
 def name(self):return Name(self.value) if tracking else self.value
 def is_dir(self):
  if mode=='stat-error' and self.value=='bad':raise PermissionError('stat denied')
  return self.directory
class Scan:
 def __init__(self,path):
  global handles,peak,changed
  if path=='/root/sub':changed=True
  if mode=='open-error' and path=='/root/sub':raise PermissionError('scan denied')
  self.path=path;self.index=0;self.closed=False;handles+=1;peak=max(peak,handles)
 def __enter__(self):return self
 def __exit__(self,*args):
  global handles
  self.closed=True;handles-=1
 def __iter__(self):return self
 def __next__(self):
  if tracking:assert Name.live<=8,('retained scan names',Name.live)
  if mode=='read-error' and self.index==1:raise OSError('scan interrupted')
  entries=[('a',False),('sub',True),('sub2',True),('link',True),('bad',False)] if self.path=='/root' else [('child',True),('nested',False)] if self.path=='/root/sub' else [('nested',False)]
  if mode=='large':
   if self.index>=1024:raise StopIteration
   entry=Entry('file-'+str(self.index))
  else:
   if self.index>=len(entries):raise StopIteration
   entry=Entry(*entries[self.index])
  self.index+=1;return entry
namespace={'_SafeValues':Values,'_safe_installation_root':'/caller'}
tree=ast.parse(source);nodes=[n for n in tree.body if isinstance(n,(ast.FunctionDef,ast.ClassDef)) and n.name in ('_safe_walk_files','_SafeMetadataLines')]
exec(compile(ast.Module(body=nodes,type_ignores=[]),'<walk>','exec'),namespace)
with patch.object(tempfile,'TemporaryFile',spool),patch('os.scandir',Scan),patch('os.path.islink',side_effect=lambda path:path=='/root/link' or mode=='symlink-change' and changed and path=='/root/sub2'):
 expected=[os.path.join(directory,name) for directory,_,names in os.walk('/root') for name in names]
 # The pinned Python 3.14 walk checks sibling symlinks when scheduling them.
 # Older host Pythons check only when entering each directory.
 if mode=='symlink-change':expected=['/root/a','/root/bad','/root/sub/nested','/root/sub/child/nested','/root/sub2/nested']
 assert handles==0
 tracking=True;peak=0;changed=False
 walked=namespace['_safe_walk_files']('/root')
 try:
  if mode=='early':assert next(walked)==expected[0]
  else:assert [str(path) for path in walked]==expected
 except PermissionError as error:
  assert mode in ('storage-error','spool-read-error') and str(error)=='storage denied'
 else:assert mode not in ('storage-error','spool-read-error')
 finally:walked.close()
 assert handles==0 and peak==1
assert stores and all(store.closed for store in stores)
assert spools and all(value.closed for value in spools)
if mode=='large':assert len(spools)==1,'one sequential directory scan must use one spool'
`],{input:JSON.stringify([readFileSync(new URL('./package-program.py',import.meta.url),'utf8'),mode]),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
