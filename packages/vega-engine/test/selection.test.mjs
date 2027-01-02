import test from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';

test('date selection coercion preserves sparse range holes and replaces the value array',async()=>{
  const view=createVegaView({signals:[{name:'rows',value:[]},{name:'candidate',value:{x:200}},{name:'matched',update:"vlSelectionTest('s',candidate)"}],data:[{name:'s',values:{signal:'rows'}}]});
  await view.render();const range=[new Date(100),,new Date(300)],row={unit:'u',fields:[{field:'x',type:'R'}],values:[range]};
  view.signal('rows',[row]);await view.render();
  assert.equal(view.signal('matched'),true);assert.notEqual(row.values[0],range);assert.equal(1 in row.values[0],false);assert.equal(row.values[0][0],100);assert.equal(row.values[0][2],300);
});

test('ordinary mark clicks create selections and retain callable field metadata',async()=>{
  const view=createVegaView({width:100,height:50,data:[{name:'store'},{name:'bars',values:[{x:1},{x:2}]}],signals:[
    {name:'fields',value:[{field:'x',type:'E'}]},
    {name:'tuple',on:[{events:'click',update:"datum && item().mark.marktype !== 'group' && indexof(item().mark.role,'legend')<0 ? {unit:'',fields:fields,values:[datum.x]} : null",force:true}]},
    {name:'modify',on:[{events:{signal:'tuple'},update:"modify('store',tuple,true)"}]},
    {name:'selected',update:"vlSelectionResolve('store','union')"},
  ],marks:[{name:'barMarks',type:'rect',from:{data:'bars'},encode:{update:{x:{signal:'(datum.x-1)*50'},width:{value:40},height:{value:40},opacity:{signal:"!length(data('store')) || vlSelectionTest('store',datum) ? 1 : 0.5"}}}}]});
  await view.render();
  const svg=new TextDecoder().decode(await view.dispatch({type:'click',item:{id:'$/0:0'},inView:true}));
  assert.deepEqual(view.signal('selected').x,[1]);
  assert.equal(typeof view.signal('fields')[0].getter,'function');
  assert.match(svg,/opacity="0.5"/);
});

test('selection intersections use literal unit indexes planned before evaluation',async()=>{
  for(const mode of ['dynamic','literal-signal','literal-mark']){
    const spec={signals:[{name:'op',value:'intersect'},{name:'selected',update:"vlSelectionTest('s',{x:2},op)"}],data:[{name:'s',values:[1,2].map(x=>({unit:'a',fields:[{field:'x',type:'E'}],values:[x]}))}]};
    if(mode==='literal-signal')spec.signals.push({name:'other',update:"vlSelectionTest('s',{x:2},'intersect')"});
    if(mode==='literal-mark')spec.marks=[{type:'rect',encode:{update:{opacity:{signal:"vlSelectionTest('s',{x:2},'intersect')?1:0"}}}}];
    const view=createVegaView(spec);await view.render();assert.equal(view.signal('selected'),mode!=='dynamic',mode);
  }
});

test('selection tuples preserve sparse arrays, aliases, getters and date coercion',async()=>{
  const view=createVegaView({signals:[{name:'items',value:[]},{name:'base',value:{unit:'u',fields:[{field:'x',type:'E'}]}},{name:'tuples',update:'vlSelectionTuples(items,base)'},{name:'candidate',value:{x:1}},{name:'matched',update:"vlSelectionTest('s',candidate)"}],data:[{name:'s',values:{signal:'tuples'}}]});
  await view.render();
  const stamp=new Date(100), sparse=[];sparse.length=3;sparse[1]={datum:{x:stamp}};
  view.signal('items',sparse).signal('candidate',{x:new Date(100)});
  // Keep sparse mapping separate from store testing, where Vega requires tuples.
  const tupleView=createVegaView({signals:[{name:'items',value:[]},{name:'base',value:{unit:'u',fields:[{field:'x',type:'E'}]}},{name:'tuples',update:'vlSelectionTuples(items,base)'}]});
  await tupleView.render();tupleView.signal('items',sparse);await tupleView.render();
  const result=tupleView.signal('tuples'),base=tupleView.signal('base');
  assert.equal(result.length,3);assert.equal(0 in result,false);assert.equal(2 in result,false);assert.equal(result[1].values[0],stamp);assert.equal(result[1].fields,base.fields);
  assert.equal(base.fields[0].getter({x:stamp}),stamp);
  view.signal('items',[{datum:{x:stamp}}]);await view.render();
  assert.equal(view.signal('matched'),true);assert.equal(view.signal('tuples')[0].values[0],100);
  const getter=view.signal('base').fields[0].getter;await view.render();assert.equal(view.signal('base').fields[0].getter,getter);
});
