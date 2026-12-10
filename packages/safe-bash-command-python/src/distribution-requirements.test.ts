import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

for(const mode of ['large','empty','egg','decode-error','early','custom','custom-instance','storage-error','empty-header','folded','surrogate','metadata-lifetime','header-copy','long-line','byte-limit','read-error','close-error','write-cancel','read-cancel'])test('native distribution requirements preserve order and fallback with caller backing: '+mode,()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import ast,asyncio,email.message,errno,importlib.metadata as metadata,io,json,pathlib,sys,tempfile,weakref
from unittest.mock import patch
source,mode=json.load(sys.stdin)
stores=[];references=[];tracking=False
class Values:
 def __init__(self):self.values={};self.closed=False;stores.append(self)
 def put(self,key,value):
  if mode=='storage-error':raise OSError('storage denied')
  self.values[key]=value
 def get(self,key):return self.values[key]
 def __iter__(self):return iter(self.values)
 def __len__(self):return len(self.values)
 def close(self):self.closed=True
spools=[]
class Spool(io.StringIO):
 def write(self,value):
  assert len(value)<=98307,('unbounded requirement write',len(value))
  if mode=='storage-error':raise OSError('storage denied')
  if mode=='write-cancel':raise asyncio.CancelledError('requirement write cancelled')
  if mode=='byte-limit' and self.tell()+len(value)>128:raise OSError(errno.ENOSPC,'requirement storage full')
  return super().write(value)
 def readline(self,size=-1):
  assert 0<size<=98307,('unbounded requirement read',size)
  if mode=='read-error':raise OSError('requirement read denied')
  if mode=='read-cancel':raise asyncio.CancelledError('requirement read cancelled')
  return super().readline(size)
 def close(self):
  if self.closed:return
  super().close()
  if mode=='close-error':raise OSError('requirement close failed')
def spool(**kwargs):
 assert kwargs==dict(mode='w+',encoding='utf-8',newline='',dir='/caller')
 result=Spool();spools.append(result);return result
namespace={'_safe_distribution_metadata':lambda distribution:__import__('contextlib').nullcontext(distribution.metadata),'_safe_metadata':metadata,'_SafeValues':Values,'_safe_installation_root':'/caller'}
tree=ast.parse(source)
selected=[node for node in tree.body if isinstance(node,(ast.FunctionDef,ast.ClassDef)) and node.name in ('_safe_header_items','_safe_header_values','_safe_distribution_requires','_SafeMetadataLines')]
exec(compile(ast.Module(body=selected,type_ignores=[]),'<requirements>','exec'),namespace)
files={'METADATA':'Name: fixture\n'+''.join('Requires-Dist: package-'+str(i)+'; python_version >= "3"\n' for i in range(1024))}
if mode in ('empty','egg'):files={'METADATA':'Name: fixture\n','requires.txt':'base>=1\n[extra:python_version >= "3"]\nchild @ https://example.test/wheel.whl\n'} if mode=='egg' else {'METADATA':'Name: fixture\n'}
if mode=='empty-header':files={'METADATA':'Name: fixture\nRequires-Dist:\n'}
if mode=='folded':files={'METADATA':'Name: fixture\nRequires-Dist: first;\n        python_version >= "3"\nRequires-Dist: second\nRequires-Dist: first\n'}
if mode=='long-line':files={'METADATA':'Name: fixture\nRequires-Dist: '+('long' * 20000)+'é😀'+'\nRequires-Dist: duplicate\nRequires-Dist: duplicate\n'}
if mode=='surrogate':files={'METADATA':'Name: fixture\nRequires-Dist: invalid-\udcff\n'}
def read_text(self,name):
 if mode=='decode-error':raise UnicodeDecodeError('utf-8',b'\xff',0,1,'invalid start byte')
 return files.get(name)
class Custom(metadata.PathDistribution):
 @property
 def requires(self):return ['custom']
dist=Custom(pathlib.Path('/fixture.dist-info')) if mode=='custom' else metadata.PathDistribution(pathlib.Path('/fixture.dist-info'))
if mode=='custom-instance':dist._read_dist_info_reqs=lambda:['instance']
native_metadata=metadata.PathDistribution.metadata.fget
class Headers(list):
 def copy(self):raise AssertionError('native header snapshot copied')
def tracked_metadata(self):
 value=native_metadata(self)
 if tracking and mode=='header-copy':value._headers=Headers(value._headers)
 references.append(weakref.ref(value));return value
original=email.message.Message.get_all
def get_all(self,name,*args):
 if tracking:assert sum(key.lower()==name.lower() for key,value in self.raw_items())<=2,'native header list materialized'
 return original(self,name,*args)
with patch.object(tempfile,'TemporaryFile',spool),patch.object(metadata.PathDistribution,'metadata',property(tracked_metadata)),patch.object(metadata.PathDistribution,'read_text',read_text),patch.object(email.message.Message,'get_all',get_all):
 failure=None
 try:expected=list(dist.requires or ())
 except Exception as error:failure=(type(error),str(error))
 if mode=='long-line':assert expected==[('long' * 20000)+'é😀','duplicate','duplicate']
 tracking=not mode.startswith('custom') and mode!='surrogate'
 iterator=namespace.get('_safe_distribution_requires',lambda value:iter(value.requires or ()))(dist)
 try:
  if mode in ('early','metadata-lifetime'):
   next(iterator)
   if mode=='metadata-lifetime':assert all(reference() is None for reference in references),'parsed metadata retained during backed requirement consumption'
  else:actual=list(iterator)
 except BaseException as error:
  errors={'storage-error':(OSError,'storage denied'),'read-error':(OSError,'requirement read denied'),'close-error':(OSError,'requirement close failed'),'write-cancel':(asyncio.CancelledError,'requirement write cancelled'),'read-cancel':(asyncio.CancelledError,'requirement read cancelled')}
  if mode=='byte-limit':assert isinstance(error,OSError) and error.errno==errno.ENOSPC
  elif mode in errors:assert (type(error),str(error))==errors[mode]
  else:assert failure==(type(error),str(error)),(failure,type(error),str(error))
 else:
  assert failure is None
  if mode not in ('early','metadata-lifetime'):assert actual==expected
  assert mode not in ('storage-error','byte-limit','read-error','close-error','write-cancel','read-cancel'),'caller backing failure was bypassed'
 finally:
  if hasattr(iterator,'close'):iterator.close()
assert all(store.closed for store in stores+spools)
if mode in ('large','early','folded','long-line'):
 assert not stores,'sequential requirements created a name index'
 assert len(spools)==1,'requirements need one sequential caller file'
if mode=='egg':assert spools,'requirements did not use caller storage'
`],{input:JSON.stringify([readFileSync(new URL('./package-program.py',import.meta.url),'utf8'),mode]),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
