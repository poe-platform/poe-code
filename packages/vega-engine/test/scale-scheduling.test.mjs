import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import scoped from './scoped-scale-reference.json' with {type:'json'};

test('scoped aggregate updates refresh child scale domains and dependent signals',async()=>{
  const view=createVegaView(scoped.spec);
  for(const step of scoped.steps){
    view.signal('step',step.step);await view.render();
    const signals=view.getState().signals['$/0:0'];
    assert.deepEqual(signals.seen,step.seen);
    assert.deepEqual(signals.counts,step.counts);
  }
});

test('scale bins retain metadata until a scale dependency changes',async()=>{
  const view=createVegaView({
    signals:[{name:'hi',value:10},{name:'extent',update:"domain('implicit')"},{name:'explicitExtent',update:"domain('explicit')"}],
    data:[{name:'rows',values:[{x:3},{x:8}],transform:[{type:'bin',field:'x',extent:[0,10],step:2,signal:'bins'}]}],
    scales:[
      {name:'implicit',type:'bin-ordinal',bins:{signal:'bins'},range:['red','blue']},
      {name:'explicit',type:'bin-ordinal',bins:{signal:'bins'},domain:[0,{signal:'hi'}],range:['red','blue']}
    ]
  });
  await view.render();const bins=view.signal('bins');
  assert.deepEqual(view.signal('extent'),[0,2,4,6,8,10]);
  Object.assign(bins,{start:2,stop:8,step:3});
  view.signal('hi',9);await view.render();
  assert.equal(view.signal('bins'),bins);
  assert.deepEqual(view.signal('extent'),[0,2,4,6,8,10]);
  assert.deepEqual(view.signal('explicitExtent'),[0,9]);
  view.signal('bins',bins,{force:true});await view.render();
  assert.deepEqual(view.signal('extent'),[0,2,4,6,8,10]);
});

test('forced authored array signals update scale parameters',async()=>{
  const view=createVegaView({signals:[{name:'extent',value:[0,10]},{name:'resolved',update:"domain('x')"}],scales:[{name:'x',domain:{signal:'extent'},range:[0,100]}]});
  await view.render();const extent=view.signal('extent');extent[1]=20;
  view.signal('extent',extent,{force:true});await view.render();
  assert.deepEqual(view.signal('resolved'),[0,20]);
});
