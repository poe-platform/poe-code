import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './domain-options-reference.json' with {type:'json'};

function input(id) {
 switch(id) {
  case 'undefined': return undefined; case 'null': return null; case 'string': return '2';
  case 'nested-null': return [[null]]; case 'date': return new Date(2); case 'bool': return true;
  case 'false': return false; case 'negative-zero': return -0; case 'nan': return NaN;
  case 'empty-string': return ''; case 'empty-array': return []; case 'hole': return Array(1);
  case 'shared': {const a=['2']; return [a,a];}
  case 'cyclic-object': {const a={};a.self=a;return a;}
  case 'cyclic-array': {const a=[];a[0]=a;return a;}
  case 'recovery':return 2;default:throw Error(id);
 }
}
const expected=x=>Array.isArray(x)?x.map(expected):x?.type==='number'?Number(x.value):x?.type==='undefined'?undefined:x;

test('domain options compare original entries before numeric setter coercion',async()=>{
 const failures=[];
 for(const c of fixture.cases) {
  const view=createVegaView({...c.spec,signals:[{name:'input',value:2},{name:'d',update:"domain('s')"},{name:'m',update:"scale('s',4)"}]});
  try {
   view.signal('input',input(c.input));await view.render();
   const domain=view.signal('d').map(x=>x instanceof Date?+x:x);
   assert.deepEqual(domain,expected(c.domain),c.id+' domain');
   if(!c.mappedExclusion)assert.deepEqual(view.signal('m'),expected(c.mapped),c.id+' map');
  } catch(error) {failures.push(c.id+': '+error.message);}
 }
 assert.deepEqual(failures,[]);
});

test('domain option retained holes cycles shared entries and force preserve identity',async()=>{
 for(const option of ['domainMin','domainMax','domainMid']) {
  const view=createVegaView({signals:[{name:'input',value:2},{name:'d',update:"domain('s')"}],scales:[{name:'s',domain:[1,8],[option]:{signal:'input'},range:[0,100],zero:false}]});
  for(const [id,value]of [['string',2],['hole',0],['shared',NaN],['cyclic-array',0],['cyclic-object',NaN],['undefined',undefined],['null',undefined],['negative-zero',-0],['recovery',2]]) {
   view.signal('input',input(id));await view.render();
   const want=value===undefined?[1,8]:option==='domainMin'?[value,8]:option==='domainMax'?[1,value]:value<1?[value,1,8]:[1,value,8];
   assert.deepEqual(view.signal('d'),want,option+'/'+id);
   const held=view.signal('input');view.signal('input',held,{force:true});await view.render();
   assert.deepEqual(view.signal('d'),want);assert.equal(view.signal('input'),held);
   if(id==='hole')assert.equal(0 in held,false);
   if(id==='shared')assert.equal(held[0],held[1]);
   if(id==='cyclic-array')assert.equal(held[0],held);
   if(id==='cyclic-object')assert.equal(held.self,held);
  }
 }
});
