import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/fs/memory';
import {mkdirFusePath,writeFuseFile,symlinkFusePath} from '@poe-code/safe-fs/runtime-core';
import {posix as path} from 'node:path';
async function memory(t,files={}){
 const fs=createMemoryFuseFileSystem();t.after(()=>fs.destroy());
 for(const[file,text]of Object.entries(files)){await mkdirFusePath(fs,path.dirname(file),{recursive:true});await writeFuseFile(fs,file,new TextEncoder().encode(text));}
 return fs;
}
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseDocument,mergeLayers} from '../dist/index.js';
import {parseDocument as sdkParse,mergeLayers as sdkMerge} from '../../config-extends/dist/index.js';
import {native} from '../dist/native.js';
test('native document parsing retains date aliases after prompt replacement',()=>{
 const result=parseDocument('---\nprompt: &date !!timestamp 2026-01-01\nfirst: *date\nsecond: *date\n---\nBody','/tmp/config.md');
 assert.equal(result.data.prompt,'Body');assert.ok(result.data.first instanceof Date);assert.equal(result.data.first,result.data.second);
});
test('foreign merging retains opaque identities, null prototypes, sparse array maps and safe keys',()=>{
// eslint-disable-next-line no-sparse-arrays -- Sparse inputs verify preservation of array holes.
 const opaque=new Date(),plain=Object.assign(Object.create(null),{leaf:opaque}),array=[plain,,opaque];
 const high=JSON.parse('{"__proto__":{"owner":"safe"},"remove":null,"prompt":""}');high.items=array;
 const result=mergeLayers([{source:'high',data:high},{source:'low',data:{prompt:'inherited',remove:true}}]);
 assert.equal(result.data.items[2],opaque);assert.equal(Object.getPrototypeOf(result.data.items[0]),null);assert.equal(result.data.items[0].leaf,opaque);assert.equal(1 in result.data.items,false);assert.equal(result.data.__proto__.owner,'safe');assert.equal(result.data.prompt,'inherited');assert.equal(Object.hasOwn(result.data,'remove'),false);
});
test('foreign getter access order matches current SDK',()=>{
 const reads=[],child={get x(){reads.push('x');return 'leaf'}},root={get a(){reads.push('a');return child},get b(){reads.push('b');return 'sibling'}};
 mergeLayers([{source:'root',data:root}]);assert.deepEqual(reads,['a','b','x','a','x','b']);
});
test('timestamp scalar YAML root follows SDK object spreading',()=>{
 assert.deepEqual(parseDocument('!!timestamp 2026-01-01','/tmp/config.yaml'),sdkParse('!!timestamp 2026-01-01','/tmp/config.yaml'));
});
test('getter exceptions retain the original error identity and iterator cleanup',()=>{
 const failure=new Error('get denied'),root={get data(){throw failure}};
 assert.throws(()=>mergeLayers([{source:'root',data:root}]),error=>error===failure);
 const closes=[],array=[root];array[Symbol.iterator]=function*(){try{yield root;}finally{closes.push('closed');}};
 assert.throws(()=>mergeLayers([{source:'root',data:{array}}]),error=>error===failure);assert.deepEqual(closes,['closed']);
});
test('array custom map and species behavior match SDK',()=>{
 class Special extends Array{}
 const item={value:'copy'},array=new Special(item,undefined);const result=mergeLayers([{source:'root',data:{array}}]);const sdk=sdkMerge([{source:'root',data:{array}}]);
 assert.equal(result.data.array.constructor,Special);assert.deepEqual(result,sdk);assert.notEqual(result.data.array[0],item);
 const custom=[item];custom.map=mapper=>({mapped:mapper(item)});assert.deepEqual(mergeLayers([{source:'root',data:{array:custom}}]),sdkMerge([{source:'root',data:{array:custom}}]));
});
test('layer data and source getters are read at the same stages as the SDK',()=>{
 function fixture(){const calls=[],data={a:'leaf'};return {calls,layer:{get data(){calls.push('data');return data;},get source(){calls.push('source');return 'root';}}};}
 const first=fixture(),second=fixture();assert.deepEqual(mergeLayers([first.layer]),sdkMerge([second.layer]));assert.deepEqual(first.calls,second.calls);
});
test('ordinary data uses one owned merge call while retaining undefined and opaque values',()=>{
 const opaque=new Date(),symbol=Symbol('leaf'),data={nested:{value:'copy'},items:[undefined,{value:opaque}],negativeZero:-0,infinity:Infinity,nan:NaN,bigint:42n,symbol,skip:undefined,remove:null,prompt:''};
 const layers=[{source:'high',data},{source:'low',data:{prompt:'inherited',skip:'filled',remove:'ignored'}}];let calls=0;const original=native.extendsOwnedMerge;
 native.extendsOwnedMerge=function(...args){calls++;return original.apply(this,args);};
 try{const result=mergeLayers(layers);assert.deepEqual(result,sdkMerge(layers));assert.equal(result.data.items[1].value,opaque);assert.equal(result.data.symbol,symbol);assert.ok(Object.is(result.data.negativeZero,-0));assert.equal(Object.hasOwn(result.data.items,0),true);assert.equal(result.data.items[0],undefined);assert.equal(calls,1);}finally{native.extendsOwnedMerge=original;}
});
test('configuration root errors preserve lone UTF-16 units in filenames',()=>{
 const path='\ud800.yaml';let expected;try{sdkParse('hello',path);}catch(error){expected=error.message;}
 assert.throws(()=>parseDocument('hello',path),error=>error.message===expected);
});
test('changing the array prototype constructor retains species behavior',()=>{
 const descriptor=Object.getOwnPropertyDescriptor(Array.prototype,'constructor');class Other extends Array{}
 Object.defineProperty(Array.prototype,'constructor',{...descriptor,value:Other});
 try{const layers=[{source:'root',data:{items:[{value:'clone'}]}}];const result=mergeLayers(layers),expected=sdkMerge(layers);assert.equal(Object.getPrototypeOf(result.data.items),Object.getPrototypeOf(expected.data.items));assert.deepEqual(result,expected);}finally{Object.defineProperty(Array.prototype,'constructor',descriptor);}
});
test('excessive recursive foreign array mapping rejects with a bounded error',()=>{
 let value='leaf';for(let index=0;index<401;index++)value=[value];
 assert.throws(()=>mergeLayers([{source:'deep',data:{value}}]),{message:'Maximum foreign array depth exceeded (32).'});
});
test('wide owned layers preserve indexed priority, nested provenance and UTF-16 keys',()=>{
 const high=Object.fromEntries(Array.from({length:128},(_,index)=>[`field${index}`,index%3===0?null:index]));
 const low=Object.fromEntries(Array.from({length:128},(_,index)=>[`field${index}`,'lower']));
 high.nested=Object.fromEntries(Array.from({length:64},(_,index)=>[`child${index}`,index%2===0?undefined:index]));low.nested=Object.fromEntries(Array.from({length:64},(_,index)=>[`child${index}`,'inherited']));high['\ud800']='unit';high['literal.dot']='literal';
 const layers=[{source:'high',data:high},{source:'low',data:low}];assert.deepEqual(mergeLayers(layers),sdkMerge(layers));
});

test('async discovery suspends without replay and preserves filesystem exceptions',async(t)=>{
 const {findBase}=await import('../dist/index.js'),calls=[],failure=Object.assign(new Error('denied'),{code:'EACCES'});
 const fs=await memory(t,{'/bases/job.yaml':'title: found'}),lookup=fs.lookup.bind(fs);
 fs.lookup=async(parent,name,options)=>{const text=new TextDecoder().decode(name);if(text.startsWith('job.'))calls.push('/bases/'+text);await Promise.resolve();return lookup(parent,name,options);};
 assert.deepEqual(await findBase('job',['/bases'],fs),{content:'title: found',filePath:'/bases/job.yaml'});
 assert.deepEqual(calls,['/bases/job.md','/bases/job.yaml']);
 fs.lookup=async()=>{throw failure;};await assert.rejects(findBase('job',['/bases'],fs),error=>error===failure);
});
test('async resolver retains opaque identities and defers original data getters',async(t)=>{
 const {resolve}=await import('../dist/index.js'),calls=[],failure=new Error('getter failed');
 const chain=[{source:'override',get data(){calls.push('data');return {settings:{own:true},get late(){throw failure}};}},{source:'document',filePath:'/work/job.yaml',content:'extends: true\nsettings: scalar\ndate: &d !!timestamp 2026-01-01\nfirst: *d\nsecond: *d'},{source:'base',path:'/bases'}];
 const files={'/bases/job.md':'---\nsettings:\n  inherited: true\n---\nHello {{name}}'},fs=await memory(t,files),read=fs.read.bind(fs);
 fs.read=async(...args)=>{assert.equal(calls.includes('data'),false);calls.push('read');return read(...args);};
 await assert.rejects(resolve(chain,{fs,view:{name:'World'}}),error=>error===failure);assert.equal(calls[0],'read');
 const result=await resolve(chain.slice(1),{fs:await memory(t,files),view:{name(){return 'World'}}});
 assert.equal(result.data.prompt,'Hello World');assert.equal(result.data.first,result.data.second);assert.ok(result.data.date instanceof Date);
});
test('rooted async prompts return both template and rendered text with missing error identity',async(t)=>{
 const {resolvePromptDocument}=await import('../dist/index.js'),missing=Object.assign(new Error('original missing'),{code:'ENOENT'});
 const fs=await memory(t);await mkdirFusePath(fs,'/work');const lookup=fs.lookup.bind(fs);
 fs.lookup=async(parent,name,options)=>{if(new TextDecoder().decode(name)==='missing.md')throw missing;return lookup(parent,name,options);};
 const result=await resolvePromptDocument({cwd:'/work',filePath:'job.md',content:'---\nextends: true\n---\nDoc({{yield}})',baseDocuments:[{filePath:'/bases/job.md',content:'Base {{name}}'}],variables:{name:'World'},fs});
 assert.equal(result.template,'Doc(Base {{name}})');assert.equal(result.prompt,'Doc(Base World)');
 await assert.rejects(resolvePromptDocument({cwd:'/work',filePath:'missing.md',fs}),error=>error===missing);
});

test('concurrent async resolutions retain independent callbacks and reuse completed machines',async(t)=>{
 const {resolve}=await import('../dist/index.js');
 for(let round=0;round<8;round++){
  const fs=await memory(t,Object.fromEntries(Array.from({length:24},(_,index)=>[`/bases/${index}.md`,`Base ${round}:${index} {{name}}`])));
  const results=await Promise.all(Array.from({length:24},(_,index)=>resolve([{source:`doc-${index}`,filePath:`/work/${index}.md`,content:'---\nextends: true\n---\nDoc({{yield}})'},{source:`base-${index}`,path:'/bases'}],{fs,view:{name:`view-${index}`}})));
  for(let index=0;index<results.length;index++){assert.equal(results[index].data.prompt,`Doc(Base ${round}:${index} view-${index})`);assert.equal(results[index].sources.prompt,`doc-${index}`);}
 }
});
test('rooted async canonical paths and overlays match SDK results, reads and failures',async(t)=>{
 const {resolvePromptDocument}=await import('../dist/index.js'),{resolvePromptDocument:sdk}=await import('../../config-extends/dist/index.js');
 const cases=[
  {cwd:'/work',filePath:'job.md',variables:{name:'World'}},
  {cwd:'/work',filePath:'missing.md',optional:true,baseDocuments:[{filePath:'/bases/missing.md',content:'Base {{name}}'}],variables:{name:'World'}},
  {cwd:'/work',filePath:'job.md',content:'---\nextends: ../outside/base.md\n---\nBody'},
  {cwd:'/work',filePath:'../outside/job.md',content:'Body'},
  {cwd:'/work',filePath:'job.md',content:'Body',basePaths:['relative']},
  {cwd:'/work',filePath:'job.md',content:'{{>snippet}}'},
  {cwd:'/work',filePath:'job.md',content:'{{required}}',validate:false},
  {cwd:'/work',filePath:'job.md',content:'{{required}}'},
 ];
 for(const canonical of ['/work','/canonical','/outside'])for(const options of cases){
  async function fixture(){
   const calls=[],fs=await memory(t,{[canonical+'/job.md']:'File {{name}}',[canonical+'/snippet.md']:'Partial {{name}}','/outside/base.md':'Outside'});
   if(canonical==='/canonical')await symlinkFusePath(fs,canonical,'/work');
   if(canonical==='/outside'){await mkdirFusePath(fs,'/work');for(const name of ['job.md','snippet.md'])await symlinkFusePath(fs,canonical+'/'+name,'/work/'+name);}
   const paths=new Map(),lookup=fs.lookup.bind(fs),read=fs.read.bind(fs);
   fs.lookup=async(parent,name,options)=>{
    const entry=await lookup(parent,name,options);
    if(entry.attr.type==='file')paths.set(entry.ino,new TextDecoder().decode((await fs.getpath(parent)).bytes())+'/'+new TextDecoder().decode(name));
    return entry;
   };
   fs.read=async(...args)=>{calls.push(paths.get(args[0]));return read(...args);};
   return {calls,fs};
  }
  const first=await fixture(),second=await fixture();let result,expected;
  try{result=await resolvePromptDocument({...options,fs:first.fs});}catch(error){result={error:error.message};}
  try{expected=await sdk({...options,fs:second.fs});}catch(error){expected={error:error.message};}
  assert.deepEqual(result,expected,JSON.stringify({canonical,options}));assert.deepEqual(first.calls,second.calls);
  if(options===cases[0]&&canonical!=='/outside'){assert.equal(result.prompt,'File World');assert.ok(first.calls.length);assert.ok(first.calls.every(file=>file===canonical+'/job.md'));}
 }
});

test('async document admission stays native and registers temporal aliases without retransferring trees',async(t)=>{
 const {resolve}=await import('../dist/index.js'),original=native.extendsParseDocument;
 native.extendsParseDocument=()=>{throw new Error('Unexpected full document transfer');};
 try{
  const result=await resolve([{source:'doc',filePath:'/work/job.yaml',content:'date: &d !!timestamp 2026-01-01\nfirst: *d\nsecond: *d\nsymbol: &s !!merge <<\nsymbolCopy: *s\nunknownSymbol: !!js/symbol shared\nprompt: Hello {{name}}'}],{fs:await memory(t),view:{name:'World'}});
  assert.equal(result.data.prompt,'Hello World');assert.equal(result.data.date,result.data.first);assert.equal(result.data.first,result.data.second);assert.ok(result.data.date instanceof Date);assert.equal(result.data.symbol,result.data.symbolCopy);assert.equal(typeof result.data.symbol,'symbol');assert.equal(result.data.symbol.description,'<<');assert.equal(result.data.unknownSymbol,'shared');
 }finally{native.extendsParseDocument=original;}
});

test('direct async admission preserves frontmatter classes, JSON diagnostics and date-key spelling',async(t)=>{
 const {resolve}=await import('../dist/index.js'),{resolve:sdk}=await import('../../config-extends/dist/index.js');
 for(const[filePath,content]of [['/work/job.md','---\n[unclosed\n---\nBody'],['/work/job.json','{invalid'],['/work/job.yaml','? !!timestamp 2026-01-01\n: keyed\ndate: &d !!timestamp 2026-01-01\nfirst: *d\nlist: [*d]']]){
  const chain=[{source:'doc',filePath,content}],options={fs:await memory(t)};let actual,expected;
  try{actual=await resolve(chain,options);}catch(error){actual={name:error.name,message:error.message};}
  try{expected=await sdk(chain,options);}catch(error){expected={name:error.name,message:error.message};}
  assert.deepEqual(actual,expected);if(actual.data){assert.equal(actual.data.date,actual.data.first);assert.equal(actual.data.first,actual.data.list[0]);}
 }
});

test('portable byte filesystems support discovery, layered configuration and prompt documents',async(t)=>{
 const own=await import('../dist/index.js'),sdk=await import('../../config-extends/dist/index.js');
 const files=new Map([
  ['/repo/base.yaml','enabled: true\nname: café 🦀\n'],
  ['/repo/prompt.md','---\nname: café\n---\nReview {{name}}.']
 ]);
 const fs=await memory(t,Object.fromEntries(files));
 assert.deepEqual(await own.findBase('base',['/repo'],fs),await sdk.findBase('base',['/repo'],fs));
 const chain=[{source:'document',filePath:'/work/base.yaml',content:'extends: true\nenabled: false\n'},{source:'base',path:'/repo'}];
 assert.deepEqual(await own.resolve(chain,{fs}),await sdk.resolve(chain,{fs}));
 const input={cwd:'/repo',filePath:'/repo/prompt.md',variables:{name:'π'},fs};
 assert.deepEqual(await own.resolvePromptDocument(input),await sdk.resolvePromptDocument(input));
});

test('document lookup resolution composes synthesized bases and preserves lookup errors',async()=>{
 const own=await import('../dist/index.js'),sdk=await import('../../config-extends/dist/index.js');
 const chain=[{source:'document',filePath:'/work/job.md',content:'---\nextends: true\n---\nDoc({{yield}})'},{source:'base',path:'/bases'}];
 const readDocument=async file=>{assert.equal(file,'/bases/job.md');return 'Base {{name}}';};
 const options={readDocument,view:{name:'World'}};
 assert.deepEqual(await own.resolveDocuments(chain,options),await sdk.resolveDocuments(chain,options));
 const failure=new Error('lookup failed');
 await assert.rejects(own.resolveDocuments(chain,{readDocument:async()=>{throw failure;}}),error=>error===failure);
});
