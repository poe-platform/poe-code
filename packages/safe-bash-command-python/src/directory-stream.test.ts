import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {pythonStatProjection} from './runtime-scripts.js';

test('Python scandir constructs entries on demand and retires cursors on close, EOF and errors',()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import json,sys,os,gc
program=json.load(sys.stdin)
opened=closed=0;handles={}
def cursor(operation,value):
 global opened,closed
 if operation=='directoryOpen':
  if value=='/missing':return json.dumps({'errno':2})
  opened+=1;handles[opened]=iter(range(4096) if value!='/empty' else ());return json.dumps({'value':opened})
 if operation=='directoryNext':
  return json.dumps({'value':next(handles[value],None)})
 if operation=='close':
  closed+=1;del handles[value];return json.dumps({})
 raise AssertionError(operation)
def callback(operation,value,*args):
 if operation=='directoryLookup':return json.dumps({'value':{'ino':int(args[0].split('-')[1])+1}})
 result=json.loads(cursor(operation,value))
 if operation=='directoryNext' and result.get('value') is not None:result['value']={'name':'entry-'+str(result['value']),'type':'file'}
 return json.dumps(result)
namespace={'_safe_stat_projection':None,'_safe_directory_cursor':callback,'_safe_runtime_mount':'/runtime'}
exec(program,namespace)
def forbidden(*args):raise AssertionError('scandir buffered the complete directory')
os.listdir=forbidden
for path in ['/data',b'/data']:
 with os.scandir(path) as entries:
  first=next(entries);second=next(entries)
  assert first.name==('entry-0' if isinstance(path,str) else b'entry-0')
  assert second.path==os.path.join(path,'entry-1' if isinstance(path,str) else b'entry-1')
  assert first.is_file() and not first.is_dir() and not first.is_symlink()
 assert list(entries)==[]
assert opened==closed==2 and not handles
with os.scandir('/empty') as entries:assert list(entries)==[]
assert opened==closed==3
for missing in ['/missing',b'/missing','',b'']:
 try:os.scandir(missing)
 except FileNotFoundError as error:assert error.filename==missing
 else:raise AssertionError('missing path did not fail at acquisition')
entries=os.scandir('/data');del entries;gc.collect()
assert opened==closed==4
try:
 with os.scandir('/data') as entries:raise RuntimeError('user error')
except RuntimeError:pass
assert opened==closed==5
`],{input:JSON.stringify(pythonStatProjection),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});

test('Python scandir preserves listed types while stat and followed symlinks still read metadata',()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import errno,json,os,stat,sys
program=json.load(sys.stdin)
types=['file','directory','symlink','character','fifo','socket']
pending=iter(types);calls=[]
def cursor(operation,value,*args):
 if operation=='directoryLookup':return json.dumps({'value':{'ino':types.index(args[0])+1}})
 if operation=='directoryOpen':return json.dumps({'value':1})
 if operation=='directoryNext':
  kind=next(pending,None)
  return json.dumps({'value':None if kind is None else {'name':kind,'type':kind}})
 if operation=='close':return '{}'
 raise AssertionError(operation)
failure=None
def metadata(path,follow):
 calls.append((path,follow))
 if failure is not None:return json.dumps({'errno':failure})
 # The path changed since readdir; the listed type remains the DirEntry hint.
 return json.dumps({'mode':stat.S_IFDIR if follow else stat.S_IFLNK,'ino':9,'dev':1,'nlink':1,'uid':0,'gid':0,'size':0,'atimeMs':0,'mtimeMs':0,'ctimeMs':0})
namespace={'_safe_stat_projection':metadata,'_safe_directory_cursor':cursor,'_safe_runtime_mount':'/runtime'}
exec(program,namespace)
with os.scandir('/data') as scan:entries={entry.name:entry for entry in scan}
for kind,entry in entries.items():
 assert entry.is_file(follow_symlinks=False)==(kind=='file')
 assert entry.is_dir(follow_symlinks=False)==(kind=='directory')
 assert entry.is_symlink()==(kind=='symlink')
 if kind!='symlink':
  assert entry.is_file()==(kind=='file')
  assert entry.is_dir()==(kind=='directory')
assert calls==[],calls
for index,kind in enumerate(types):
 assert entries[kind].inode()==index+1
assert calls==[],calls
link=entries['symlink']
assert link.is_dir() and not link.is_file()
assert calls==[('/data/symlink',True)]
assert stat.S_ISLNK(link.stat(follow_symlinks=False).st_mode)
assert calls==[('/data/symlink',True),('/data/symlink',False)]
assert entries['file'].is_file()
assert stat.S_ISDIR(entries['file'].stat().st_mode)
assert entries['file'].is_file(),'stat must not overwrite the directory-entry type'
# Broken links report false; permission errors still escape. Failed stats are
# retried, as with a native DirEntry, and a successful result is cached.
pending=iter(['symlink'])
with os.scandir('/data') as scan:link=next(scan)
failure=errno.ENOENT
assert not link.is_file() and not link.is_dir() and link.is_symlink()
failure=errno.EACCES
try:link.is_dir()
except PermissionError:pass
else:raise AssertionError('followed link permission failure hidden')
failure=None
assert link.is_dir()
# The interpreter's bootstrap mount has names only, so it still needs stat.
os.listdir=lambda path:['item']
before=len(calls)
with os.scandir('/runtime') as scan:entry=next(scan)
assert entry.inode()==9 and len(calls)==before+1
assert entry.is_dir() and len(calls)==before+2
`],{input:JSON.stringify(pythonStatProjection),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});

test('Python scandir skips vanished entries and closes cursors when inode lookup fails',()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import errno,json,os,sys
program=json.load(sys.stdin)
pending=iter(['vanished','kept']);closed=[];failure=None
def cursor(operation,*args):
 if operation=='directoryOpen':return json.dumps({'value':1})
 if operation=='directoryNext':
  name=next(pending,None)
  return json.dumps({'value':None if name is None else {'name':name,'type':'file'}})
 if operation=='directoryLookup':
  assert args[0]==1
  if args[1]=='vanished':return json.dumps({'errno':errno.ENOENT})
  if failure:return json.dumps({'errno':failure})
  return json.dumps({'value':{'ino':42}})
 if operation=='close':closed.append(args[0]);return '{}'
 raise AssertionError(operation)
exec(program,{'_safe_stat_projection':None,'_safe_directory_cursor':cursor,'_safe_runtime_mount':'/runtime'})
with os.scandir('/data') as scan:
 entry=next(scan)
 assert entry.name=='kept' and entry.inode()==42
 assert list(scan)==[]
assert closed==[1]
pending=iter(['kept']);failure=errno.EACCES
scan=os.scandir('/data')
try:next(scan)
except PermissionError:pass
else:raise AssertionError('inode lookup failure hidden')
assert closed==[1,1] and list(scan)==[]
`],{input:JSON.stringify(pythonStatProjection),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
