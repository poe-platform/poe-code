import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {pythonPackageProgramGzip} from './package-program.generated.js';

test('saved-record restoration validates snapshots while retaining only the current native record',()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import base64,gzip
import ast,asyncio,json,sys,types,gc
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.utils import canonicalize_name
source=gzip.decompress(base64.b64decode(json.load(sys.stdin))).decode();tree=ast.parse(source)
start=next(i for i,node in enumerate(tree.body) if isinstance(node,ast.Assign) and any(isinstance(target,ast.Name) and target.id=='_safe_uninstall' for target in node.targets))
end=next(i for i,node in enumerate(tree.body[start:],start) if isinstance(node,ast.If) and isinstance(node.test,ast.Name) and node.test.id=='_safe_metadata_only')
code=compile(ast.Module(body=tree.body[start:end],type_ignores=[]),'<saved records>','exec',flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
class Record(list):
 live=0
 def __init__(self,value):
  super().__init__(value);Record.live+=1
  assert Record.live<=3,'complete snapshot retained in Python'
 def __del__(self):Record.live-=1
def decode(value):
 global decoded
 parsed=json.loads(value)
 if isinstance(parsed,list):
  if parsed and isinstance(parsed[0],list):return [Record(row) for row in parsed]
  if len(parsed)>=5:
   decoded+=1;return Record(parsed)
 return parsed
class Result:
 def __init__(self,value):self.value=value
 def __await__(self):
  if False:yield
  return self.value
sys.modules['pyodide.ffi']=types.SimpleNamespace(run_sync=lambda result:result.value)
def row(name,legacy=False):return [name,'Name: '+name+'\nVersion: 1\n','file:///'+name+'.whl',[],[]]+([] if legacy else ['origin-'+name])
large=row('large');large[1]+='x'*50000
paths=row('paths');paths[3]=['/file-'+str(i)+' \" ] 😀' for i in range(4096)];paths[4]=['/long-'+('x'*20000)]
for rows in [None,[],[large],[paths],[row('x'*20000)],[row('package-'+str(i),i%2==0) for i in range(130)],[row('duplicate'),row('duplicate')],[row('NonCanonical')],[row('package>=1')]]:
 index={};sealed=False;decoded=0;field_reads=[]
 def request(operation,key=None,value=None,field=None):
  global sealed
  if operation=='start':return Result(-1 if rows is None else len(rows))
  if operation=='read':return Result(json.dumps(rows[key])[value:value+8192])
  if operation=='field':
   field_reads.append((key,field,value))
   record=rows[index[key]] if key in index else None
   return Result(json.dumps(record[field] if record is not None and field<len(record) else None)[value:value+8192])
  if operation=='has':return Result(key in index)
  if operation=='add':
   assert not sealed
   index[key]=value;return Result(None)
  if operation=='seal':sealed=True;return Result(None)
  if operation=='get':
   assert sealed
   return Result(json.dumps(rows[index[key]] if key in index else None)[value:value+8192])
  raise AssertionError(operation)
 namespace={'_safe_json':types.SimpleNamespace(loads=decode,JSONDecoder=json.JSONDecoder,JSONDecodeError=json.JSONDecodeError),'_safe_package_uninstall_json':'{}','_safe_package_restore_json':'[]','_safe_package_record':request,'_SafeRequirement':Requirement,'_safe_name':canonicalize_name}
 invalid=rows and (rows[0][0] in ['duplicate','NonCanonical','package>=1'])
 try:
  pending=eval(code,namespace)
  if pending is not None:asyncio.run(pending)
 except ValueError as error:
  assert invalid and str(error)=='Invalid Python package metadata snapshot',error
 else:
  assert not invalid
  assert decoded==0,'startup decoded complete metadata records merely to index names'
  assert namespace['_safe_metadata_only']==(rows is not None)
  records=namespace['_safe_record_by_name']
  assert len(records)==len(rows or [])
  assert list(records)==[row[0] for row in rows or []]
  assert decoded==0,'name iteration decoded complete metadata records'
  for row in rows or []:assert records.origin(row[0])==(row[5] if len(row)==6 else None)
  assert records.origin('missing') is None
  assert decoded==0,'origin lookup decoded complete metadata records'
  for ordinal,(name,value) in enumerate(records.items()):
   expected=rows[ordinal] if len(rows[ordinal])==6 else rows[ordinal]+[None]
   assert value==expected
   assert records[name]==expected and records.origin(name)==expected[5]
  assert records.get('missing') is None
  assert 'missing' not in records
  class ScalarDecoder(json.JSONDecoder):
   def raw_decode(self,*args,**kwargs):
    value,end=super().raw_decode(*args,**kwargs)
    assert not isinstance(value,list),'native removal list materialized'
    return value,end
  namespace['_safe_json'].JSONDecoder=ScalarDecoder
  before=decoded
  for row in rows or []:
   for field in (3,4):
    iterator=records.paths(row[0],field);reads=len(field_reads)
    if row[field]:
     assert next(iterator)==row[field][0]
     assert len(field_reads)-reads<=1+len(json.dumps(row[field][0]))//8192,'first path waited for the entire list'
     assert list(iterator)==row[field][1:]
    else:assert list(iterator)==[]
  assert decoded==before,'path traversal decoded whole records'
  namespace['_safe_json'].JSONDecoder=json.JSONDecoder
  if rows and rows[0][0]=='paths':
   for wire in ['[]',' [ \"a\" , \"\\ud83d\\ude00\" ] ','[','[1]','[[]]','[\"a\",]','[\"a\" \"b\"]','[\"a\"]null','[\"a\"]'+chr(11)]:
    namespace['_safe_package_record']=lambda operation,key,offset,field:Result(wire[offset:offset+1])
    try:expected=json.loads(wire)
    except ValueError:expected=None
    valid=isinstance(expected,list) and all(isinstance(value,str) for value in expected)
    try:actual=list(records.paths('paths',3))
    except ValueError:assert not valid,wire
    else:assert valid and actual==expected,wire
   namespace['_safe_package_record']=request
  namespace['_safe_package_record']=lambda operation,*args:Result(False) if operation=='field' else request(operation,*args)
  for row in rows or []:assert records.origin(row[0])==(row[5] if len(row)==6 else None)
  assert records.origin('missing') is None
  for row in rows or []:
   for field in (3,4):assert list(records.paths(row[0],field))==row[field]
 namespace.clear();gc.collect()
`],{input:JSON.stringify(pythonPackageProgramGzip),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
