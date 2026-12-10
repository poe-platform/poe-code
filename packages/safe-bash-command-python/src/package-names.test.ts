import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

test('resolved package names use caller storage with set semantics and bounded guest retention',()=>{
 const source=readFileSync(new URL('./package-program.py',import.meta.url),'utf8');
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import ast,asyncio,contextlib,errno,gc,io,json,os,sys,types
from collections.abc import MutableSet
from pip._vendor.packaging.requirements import Requirement as NativeRequirement
from unittest.mock import patch
class Name(str):
 live=0
 def __new__(cls,value):
  obj=super().__new__(cls,value);cls.live+=1;return obj
 def __del__(self):Name.live-=1
class Source(str):
 live=0
 def __new__(cls,value):
  obj=super().__new__(cls,value);cls.live+=1;return obj
 def __del__(self):Source.live-=1
class Requirement(NativeRequirement):
 live=0
 def __init__(self,name):
  super().__init__(name);Requirement.live+=1
 def __del__(self):Requirement.live-=1
 def __str__(self):return Source(super().__str__())
files={};directories={'/owned'};children={};serial=0;denied=False
opened={};live_files=set();peak_files=0;flush_failure=None;entry_failure=None;index_flush_failure=None;close_failure=None;deferred_journal=False
class File(io.StringIO):
 def __init__(self,path,mode):
  global peak_files
  if denied:raise PermissionError('denied')
  if mode=='r' and path not in files:raise FileNotFoundError(path)
  self.path,self.mode=path,mode;self.closing=False
  super().__init__(files.get(path,'') if mode in ('r','a') else '')
  if mode=='a':self.seek(0,2)
  opened[path]=opened.get(path,0)+1;live_files.add(self);peak_files=max(peak_files,len(live_files))
 def flush(self):
  if self.closed:return
  if self.path.endswith('/index') and index_flush_failure is not None:raise index_flush_failure
  if self.path.endswith('/journal') and self.mode=='a' and flush_failure is not None:raise flush_failure
  if deferred_journal and self.path.endswith('/journal') and self.mode=='a' and not self.closing:return
  if self.mode!='r':
   files[self.path]=self.getvalue();children.setdefault(os.path.dirname(self.path),set()).add(self.path)
 def close(self):
  if self.closed:return
  self.closing=True
  try:self.flush()
  finally:live_files.discard(self);super().close()
  if self.path.endswith('/journal') and self.mode=='a' and close_failure is not None:raise close_failure
 def write(self,text):
  if self.path.endswith('/index') and entry_failure is not None:
   super().write(text[:3])
   raise entry_failure
  return super().write(text)
 def readline(self,size=-1):
  if denied:raise PermissionError('denied')
  if self.path.endswith('/index'):assert size>=0,'unbounded index read'
  return super().readline(size)
def mkdir(path,exist_ok=False):
 while path not in directories:
  directories.add(path);parent=os.path.dirname(path);children.setdefault(parent,set()).add(path);path=parent
def temporary(*,dir,prefix):
 global serial
 assert dir=='/owned' or dir.startswith('/owned/');serial+=1;path=dir+'/'+prefix+str(serial);mkdir(path);return path
def unlink(path):
 if path not in files:raise FileNotFoundError(path)
 del files[path];children[os.path.dirname(path)].remove(path)
def rmdir(path):
 if path not in directories:raise FileNotFoundError(path)
 if children.get(path):raise OSError(errno.ENOTEMPTY,'not empty')
 directories.remove(path);children[os.path.dirname(path)].remove(path);children.pop(path,None)
pm=types.ModuleType('micropip.package_manager');pm.Transaction=type('Transaction',(),{})
micropip=types.ModuleType('micropip');micropip.package_manager=pm
sys.modules['micropip']=micropip;sys.modules['micropip.package_manager']=pm
evolving=False;rounds=0
async def install(requirements,**kwargs):
 global rounds
 if evolving:
  gc.collect();assert Source.live<=len(requirements)+8,('past resolution strings retained',Source.live,len(requirements))
  if requirements and requirements[0].startswith('leaf-'):rounds+=1
 gc.collect();assert Requirement.live<=8,('parsed roots retained during install',Requirement.live)
 assert Name.live<=8,('requested/extras names retained during install',Name.live)
def distributions():
 if evolving:
  yield types.SimpleNamespace(metadata={'Name':'root'},version='1',requires=['leaf-'+str(rounds)+'-'+str(i)+'>=1' for i in range(64)] if rounds<3 else [])
  return
 for i in range(1024):
  yield types.SimpleNamespace(metadata={'Name':'package-'+str(i)},version='1',requires=[])
  assert Name.live<=8,('version names retained during scan',Name.live)
namespace={'_safe_distribution_version':lambda distribution:distribution.version,'_safe_distribution_metadata':lambda distribution:__import__('contextlib').nullcontext(distribution.metadata),'_safe_distribution_requires':lambda distribution:(value for value in distribution.requires or ()),'_SafeRequirement':Requirement,'_safe_name':Name,'_safe_preloaded':set(),'_safe_metadata':types.SimpleNamespace(distributions=distributions),'_safe_manager':types.SimpleNamespace(install=install),'_safe_validate':lambda roots:None,'_safe_package_pre':False,'_SafeMutableSet':MutableSet,'_safe_installation_root':'/owned'}
tree=ast.parse(json.load(sys.stdin))
selected=[n for n in tree.body if isinstance(n,(ast.ClassDef,ast.AsyncFunctionDef)) and n.name in ('_SafeNames','_SafeValues','_SafeRequirements','_SafeResolutions','_safe_parse_sources','_safe_resolve')]
exec(compile(ast.Module(body=selected,type_ignores=[]),'<package names>','exec'),namespace)
with contextlib.ExitStack() as stack:
 for target,replacement in [('builtins.open',lambda path,mode='r',**kwargs:File(path,mode)),('tempfile.mkdtemp',temporary),('os.makedirs',mkdir),('os.unlink',unlink),('os.rmdir',rmdir)]:stack.enter_context(patch(target,replacement))
 roots=asyncio.run(namespace['_safe_parse_sources'](('package-'+str(i) for i in range(1024))))
 gc.collect();assert Requirement.live<=4,('parsed source roots retained',Requirement.live)
 managed=asyncio.run(namespace['_safe_resolve'](roots))
 roots.close()
 gc.collect()
 assert len(managed)==1024
 assert Name.live<=4,('resolved names retained in guest',Name.live)
 assert set(managed)=={'package-'+str(i) for i in range(1024)}
 native_sorted=sorted
 def bounded_sorted(values):
  assert len(values)<=64,('whole inventory sort',len(values))
  return native_sorted(values)
 before_files=set(files);before_directories=set(directories)
 with patch('builtins.sorted',bounded_sorted):
  assert list(managed.ordered())==native_sorted(managed)
  assert list(managed.ordered(key=len))==native_sorted(managed,key=len)
 assert set(files)==before_files and directories==before_directories
 ordered=managed.ordered();assert next(ordered)=='package-0';ordered.close()
 assert set(files)==before_files and directories==before_directories
 managed.add('package-4');assert len(managed)==1024
 managed.discard('package-4');managed.discard('absent');assert len(managed)==1023 and 'package-4' not in managed
 managed.add('package-4');assert len(managed)==1024 and list(managed).count('package-4')==1
 for name in ['caf\u00e9','x'*300,'../outside','a/b','A','a','']:
  managed.add(name);assert name in managed
 shared=['a'*50,'a'*51,'a'*100,'a'*101,'é'*25,'é'*26,'journal','entry','value']
 for name in shared:managed.add(name)
 for name in shared:
  managed.discard(name)
  assert name not in managed
  assert all(other in managed for other in shared[shared.index(name)+1:])
 assert all(p.startswith('/owned/') for p in files)
 denied=True
 try:'package-4' in managed
 except PermissionError:pass
 else:raise AssertionError('read error hidden as absent name')
 denied=False
 original=managed.index.getvalue();managed.index.seek(0);managed.index.write('9'*len(original))
 try:'package-4' in managed
 except ValueError:pass
 else:raise AssertionError('oversized ordinal admitted')
 managed.index.seek(0);managed.index.truncate();managed.index.write(original)
 managed.close();assert not files and directories=={'/owned'},(len(files),directories)
 assert not live_files
 # A batch retains one canonical journal handle, flushes before publishing
 # entries, and closes that handle when traversal or retirement takes over.
 batch=namespace['_SafeNames']()
 for i in range(128):
  batch.add(str(i))
  assert json.loads(files[batch.journal].splitlines()[-1])==[str(i+1),str(i)]
 assert opened[batch.journal]<=2,('journal reopened for every insertion',opened[batch.journal])
 assert sum(path.startswith(batch.root+'/') for path in files)<=2,'package names created one backing file per entry'
 assert len(live_files)==2
 assert list(batch)==[str(i) for i in range(128)] and live_files=={batch.index}
 batch.add('later');assert list(batch)[-1]=='later' and live_files=={batch.index}
 batch.add('last');batch.close();assert not live_files
 # A deletion during traversal must invalidate the journal-only path immediately.
 batch=namespace['_SafeNames'](['first','second','third'])
 traversal=iter(batch);assert next(traversal)=='first'
 batch.discard('second');assert list(traversal)==['third']
 batch.add('second');assert list(batch)==['first','third','second']
 batch.close();assert not live_files
 # Bucket collisions still compare exact names and preserve insertion order.
 with patch('builtins.hash',return_value=0):
  batch=namespace['_SafeNames'](str(i) for i in range(128))
  assert all(str(i) in batch for i in range(128)) and 'absent' not in batch
  batch.discard('64');batch.add('64')
  assert list(batch)==[str(i) for i in range(128) if i!=64]+['64']
  batch.close();assert not live_files
 # Some canonical providers publish a writable handle only at close.
 deferred_journal=True
 batch=namespace['_SafeNames'](str(i) for i in range(128))
 assert files[batch.journal]==''
 assert list(batch)==[str(i) for i in range(128)] and live_files=={batch.index}
 batch.add('later');batch.close()
 assert not live_files and not files and directories=={'/owned'}
 deferred_journal=False
 # Failed publication must retain its original error and no committed entry.
 for failure in (PermissionError('journal denied'),asyncio.CancelledError()):
  batch=namespace['_SafeNames'](['before'])
  flush_failure=failure
  try:batch.add('unpublished')
  except BaseException as error:assert error is failure
  else:raise AssertionError('journal failure swallowed')
  flush_failure=None
  assert 'unpublished' not in batch and list(batch)==['before']
  batch.close();assert not live_files
 for failure in (PermissionError('entry denied'),asyncio.CancelledError()):
  batch=namespace['_SafeNames'](['before'])
  entry_failure=failure
  try:batch.add('unpublished')
  except BaseException as error:assert error is failure
  else:raise AssertionError('entry failure swallowed')
  entry_failure=None
  assert list(batch)==['before'],'unpublished journal entry became visible'
  batch.add('after');assert list(batch)==['before','after'],'partial append corrupted an earlier name'
  batch.close();assert not live_files
 # Failed flushes must not publish a bucket head or overwrite its old chain.
 for failure in (PermissionError('index flush denied'),asyncio.CancelledError()):
  with patch('builtins.hash',return_value=0):
   batch=namespace['_SafeNames'](['before'])
   index_flush_failure=failure
   try:batch.add('unpublished')
   except BaseException as error:assert error is failure
   else:raise AssertionError('index flush failure swallowed')
   index_flush_failure=None
   assert 'before' in batch and 'unpublished' not in batch
   batch.add('after');assert list(batch)==['before','after']
   batch.close();assert not live_files
 # A journal close failure must also retire the index descriptor.
 batch=namespace['_SafeNames'](['before'])
 close_failure=OSError('journal close failed')
 try:batch.close()
 except OSError as error:assert error is close_failure
 else:raise AssertionError('journal close failure swallowed')
 assert not live_files,'index descriptor leaked after journal close failure'
 close_failure=None
 batch.close()
 # A partially completed retirement can be retried without losing value cleanup.
 batch=namespace['_SafeValues']();batch.put('retained','value')
 cleanup_failure=PermissionError('value removal denied')
 def refuse_value(path):
  if path.endswith('.value'):raise cleanup_failure
  unlink(path)
 with patch('os.unlink',side_effect=refuse_value):
  try:batch.close()
  except PermissionError as error:assert error is cleanup_failure
  else:raise AssertionError('cleanup failure swallowed')
 batch.close();assert not files and directories=={'/owned'}
 # Real buffered Python IO retries failed writes on seek and close. Even when
 # the storage error persists, retirement must release the descriptor and files.
 class IndexRaw(io.RawIOBase):
  def __init__(self,path):
   self.path=path;self.data=io.BytesIO();self.failure=None
   files[path]='';children.setdefault(os.path.dirname(path),set()).add(path)
  def readable(self):return True
  def writable(self):return True
  def seekable(self):return True
  def tell(self):return self.data.tell()
  def seek(self,*args):return self.data.seek(*args)
  def readinto(self,buffer):
   chunk=self.data.read(len(buffer));buffer[:len(chunk)]=chunk;return len(chunk)
  def write(self,data):
   if self.failure is not None:raise self.failure
   count=self.data.write(data);files[self.path]=self.data.getvalue().decode('ascii');return count
 for failure in (PermissionError('index writes denied'),OSError(errno.ENOSPC,'index storage full'),asyncio.CancelledError()):
  raw=None
  def buffered_open(path,mode='r',**kwargs):
   global raw
   if not path.endswith('/index'):return File(path,mode)
   raw=IndexRaw(path)
   return io.TextIOWrapper(io.BufferedRandom(raw),encoding='utf-8',newline='')
  with patch('builtins.open',side_effect=buffered_open):
   batch=namespace['_SafeNames'](['before']);raw.failure=failure
   try:batch.add('unpublished')
   except BaseException as error:assert error is failure
   else:raise AssertionError('buffered write failure swallowed')
   try:batch.close()
   except BaseException as error:assert error is failure
   else:raise AssertionError('buffered close failure swallowed')
   assert batch.index.closed and raw.closed
   assert not files and directories=={'/owned'},'buffered close failure prevented scratch cleanup'
 # A constructor has no caller to retire its writer if an entry write fails.
 # Even a secondary close failure must leave the entry error unchanged.
 for failure in (PermissionError('entry denied'),asyncio.CancelledError()):
  batch=namespace['_SafeNames'].__new__(namespace['_SafeNames'])
  entry_failure=failure;close_failure=OSError('journal close failed')
  try:batch.__init__(['unpublished'])
  except BaseException as error:assert error is failure
  else:raise AssertionError('entry failure swallowed')
  entry_failure=close_failure=None
  assert not live_files
  batch.close();assert not files and directories=={'/owned'}
 for size in (0,1,63,64,65,129):
  names=namespace['_SafeNames'](str(i) for i in range(size))
  before_sort=serial
  with patch('builtins.sorted',bounded_sorted):
   assert list(names.ordered())==native_sorted(names)
   assert list(names.ordered(key=len))==native_sorted(names,key=len)
  if size<=64:assert serial==before_sort,'bounded package sort created scratch directories'
  else:assert serial==before_sort+2,'large package sort did not use caller storage'
  before_files=set(files);before_directories=set(directories)
  ordered=names.ordered(key=len);next(ordered,None);ordered.close()
  assert set(files)==before_files and directories==before_directories
  assert live_files=={names.index},'package sort leaked a reader'
  if size:
   failure=PermissionError('sort key failed')
   def failing_key(name):
    if name==str(size-1):raise failure
    return len(name)
   before_failure=serial
   try:list(names.ordered(key=failing_key))
   except PermissionError as error:assert error is failure
   else:raise AssertionError('sort key failure swallowed')
   assert set(files)==before_files and directories==before_directories
   if size>64:assert serial==before_failure+1,'sort failure did not exercise spill cleanup'
  names.close()
 values=namespace['_SafeValues']()
 values.put('extras',['feature','other']);values.put('version','1');values.put('version','2');values.put('null',None)
 assert len(values)==3 and values.get('version')=='2' and values.get('extras')==['feature','other']
 assert values.get('absent','default')=='default' and values.get('null','default') is None
 files[values.path('version','value')]='{'
 try:values.get('version')
 except ValueError:pass
 else:raise AssertionError('corrupt graph record admitted')
 values.close()
 without=asyncio.run(namespace['_safe_resolve']([Requirement('only')],no_deps=True))
 assert set(without)=={'only'};without.close()
 assert not files and directories=={'/owned'},(len(files),directories)
 evolving=True
 resolved=asyncio.run(namespace['_safe_resolve']([Requirement('root')]))
 assert rounds==3 and len(resolved)==193
 resolved.close();gc.collect();assert Source.live==0
 assert not files and directories=={'/owned'},(len(files),directories)
 # Digest collisions must still compare exact records, including differing
 # counts and escaped text. No past input strings may remain in guest state.
 history=namespace['_SafeResolutions']()
 class Digest:
  def update(self,value):pass
  def hexdigest(self):return 'collision'
 with patch('hashlib.sha256',Digest):
  assert not history.repeated([])
  assert not history.repeated([Source('first>=1')])
  assert not history.repeated([Source('first>=1'),Source('second>=2')])
  assert not history.repeated([Source('quote"\\path\né')])
  assert history.repeated([Source('first>=1')])
  assert history.repeated([Source('first>=1'),Source('second>=2')])
  assert history.repeated([Source('quote"\\path\né')])
  assert history.repeated([])
  gc.collect();assert Source.live==0,('history retained input strings',Source.live)
  path=history.path('collision','value');original=files[path]
  for corrupt in ['9'*1024, '1\n'+json.dumps('x'*1024)+'\n', '1\nnull\n', '1\n']:
   files[path]=corrupt
   try:history.repeated([Source('first>=1')])
   except ValueError:pass
   else:raise AssertionError('corrupt resolution history admitted')
  files[path]=original
 history.close()
 assert not files and directories=={'/owned'},(len(files),directories)
 # Run the real uninstall block against the same virtual backing.
 start=next(i for i,n in enumerate(tree.body) if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='_safe_removed' for t in n.targets))
 end=next(i for i,n in enumerate(tree.body) if i>start and isinstance(n,ast.Expr) and isinstance(n.value,ast.Call) and isinstance(n.value.func,ast.Attribute) and isinstance(n.value.func.value,ast.Name) and n.value.func.value.id=='_safe_managed')
 uninstall_code=compile(ast.Module(body=tree.body[start:end],type_ignores=[]),'<uninstall state>','exec',flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
 class Version(str):
  live=0
  def __new__(cls,value):
   obj=super().__new__(cls,value);cls.live+=1;return obj
  def __del__(self):Version.live-=1
  def __radd__(self,other):return Source(str(other)+str(self))
 removed=[];emitted=[]
 class Missing(Exception):pass
 def installed():
  for i in range(1024):
   yield types.SimpleNamespace(metadata={'Name':'package-'+str(i)},version=Version('1'))
   assert Name.live<=8,('uninstall target names retained',Name.live)
   assert Version.live<=8,('uninstall versions retained',Version.live)
 def distribution(name):
  if name in removed:raise Missing(name)
  return types.SimpleNamespace(version=Version('1'))
 def uninstall(names):
  assert Source.live<=8,('uninstall removed names retained',Source.live)
  removed.extend(str(name) for name in names)
 async def emit(channel,value):emitted.append((channel,str(value)))
 restored=namespace['_SafeNames']('package-'+str(i) for i in range(1024))
 namespace.update(_safe_json=json,_safe_uninstall={'packages':['package-'+str(i) for i in range(1024)]+['package-0','absent'], 'yes':True},_safe_name=Name,_safe_preloaded=set(),_safe_managed=set(),_safe_restored_names=restored,_safe_package_emit=emit,_safe_manager=types.SimpleNamespace(uninstall=uninstall),_safe_metadata=types.SimpleNamespace(distributions=installed,distribution=distribution,PackageNotFoundError=Missing,MetadataPathFinder=types.SimpleNamespace(invalidate_caches=lambda:None)))
 asyncio.run(eval(uninstall_code,namespace))
 assert removed==['package-'+str(i) for i in range(1024)]
 assert not any('Successfully' in text for _,text in emitted),'success preceded manifest publication'
 asyncio.run(namespace['_safe_publish_uninstalled']())
 assert [text for _,text in emitted if 'Successfully' in text]==['  Successfully uninstalled package-'+str(i)+'-1\n' for i in range(1024)]
 assert emitted.count(('stderr','WARNING: Skipping absent as it is not installed.\n'))==1
 restored.close()
 assert not files and directories=={'/owned'},(len(files),directories)
 for failure in (PermissionError('output denied'),asyncio.CancelledError()):
  pending=namespace['_SafeValues']();pending.put('0','package-0-1');pending.put('1','package-1-1')
  calls=[]
  async def fail_emit(channel,text):
   calls.append(text)
   raise failure
  namespace.update(_safe_removed=pending,_safe_package_emit=fail_emit)
  async def check_failure():
   try:await namespace['_safe_publish_uninstalled']()
   except BaseException as error:assert error is failure
   else:raise AssertionError('publication output failure swallowed')
  asyncio.run(check_failure())
  assert calls==['  Successfully uninstalled package-0-1\n']
  assert not files and directories=={'/owned'},(len(files),directories)
 assert not live_files and peak_files<=32,('unbounded retained descriptors',peak_files)
`],{input:JSON.stringify(source),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
