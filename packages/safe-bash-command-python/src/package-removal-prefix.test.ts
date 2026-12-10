import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

test('removal listing avoids repeated index reads for consecutive covered files',()=>{
 const result=spawnSync(process.env.LLM_TEST_PYTHON??'python3',['-B','-c',String.raw`
import ast,json,sys
source=json.load(sys.stdin)
memberships=0
stores=[]
class Names:
 def __init__(self):self.values={};self.closed=False;stores.append(self)
 def add(self,value):self.values[value]=None
 def __contains__(self,value):
  global memberships
  memberships+=1
  return value in self.values
 def __iter__(self):return iter(self.values)
 def ordered(self,key=None):yield from sorted(self.values,key=key)
 def close(self):self.closed=True
paths=['/site/package/__init__.py']+['/site/package/file-'+str(index).zfill(5)+'.py' for index in range(1024)]
namespace={'_SafeNames':Names,'_safe_distribution_files':lambda distribution:iter(paths),'_safe_walk_files':lambda folder:(value for value in ())}
tree=ast.parse(source)
selected=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name=='_safe_removal_listing']
exec(compile(ast.Module(body=selected,type_ignores=[]),'<removal prefix>','exec'),namespace)
listing=namespace['_safe_removal_listing'](None)
try:
 assert list(next(listing))==['/site/package/*']
 assert list(next(listing))==[]
 assert next(listing,None) is None
finally:listing.close()
assert all(store.closed for store in stores)
assert memberships<len(paths)//8,('repeated covering-prefix reads',memberships)
`],{input:JSON.stringify(readFileSync(new URL('./package-program.py',import.meta.url),'utf8')),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
