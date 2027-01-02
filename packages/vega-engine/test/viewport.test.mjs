import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createVegaView} from '../dist/index.js';

const spec={width:100,height:60,padding:5,signals:[{name:'left',value:-10}],marks:[{type:'rect',encode:{update:{x:{signal:'left'},width:{value:20},height:{value:10}}}}]};
const text=bytes=>new TextDecoder().decode(bytes);

test('implicit dimension getters publish the fitted values after every layout',async()=>{
  const plain=createVegaView({width:100,height:60});
  await plain.render();
  assert.equal(plain.signal('width'),100);
  assert.equal(plain.signal('height'),60);
  const cases=JSON.parse(await readFile(new URL('./fit-retained-reference.json',import.meta.url),'utf8'));
  for(const {spec,states} of cases){
    const view=createVegaView(spec);
    for(const {step,inner} of states){
      for(const [name,value] of Object.entries(step.signals??{}))view.signal(name,value);
      if(step.resize)view.resize();
      await view.render();
      assert.deepEqual([view.signal('width'),view.signal('height')],inner);
      const saved=view.getState().signals.$;
      assert.deepEqual([saved.width,saved.height],inner);
    }
  }
});

test('root dimension references merge authored updates and event handlers',async()=>{
  const cases=JSON.parse(await readFile(new URL('./root-dimensions-reference.json',import.meta.url),'utf8'));
  for(const {label,spec,states} of cases){
    const view=createVegaView(spec);
    for(const state of states){
      view.signal('phase',state.phase);
      const svg=text(await view.render());
      assert.deepEqual([view.signal('width'),view.signal('height')],state.inner,label);
      assert.ok(svg.includes(`width="${state.dimensions[0]}" height="${state.dimensions[1]}"`),label);
    }
  }
});

test('implicit width and height setters survive initial render, updates, and state restoration',async()=>{
  const source={width:100,height:60,padding:5,signals:[{name:'dimensions',update:'[width,height]'}],scales:[{name:'x',domain:[0,1],range:'width'}],marks:[{type:'rect',encode:{update:{width:{scale:'x',value:1},height:{signal:'height'}}}}]};
  const view=createVegaView(source).signal('width',130).signal('height',80);
  assert.match(text(await view.render()),/width="140" height="90"/);
  assert.deepEqual(view.signal('dimensions'),[130,80]);
  view.signal('width',140).signal('height',90);
  const output=text(await view.render());
  assert.match(output,/width="150" height="100"/);
  assert.match(output,/<rect[^>]*width="140" height="90"/);
  assert.deepEqual(view.signal('dimensions'),[140,90]);
  const restored=createVegaView(source,{state:view.getState()});
  assert.match(text(await restored.render()),/width="150" height="100"/);
  assert.equal(restored.signal('width'),140);
});

test('resize is synchronous, chainable, and consumed by the next render',async()=>{
  const view=createVegaView(spec);
  assert.equal(view.resize(),view);
  assert.match(text(await view.render()),/width="120" height="70"/);
  view.signal('left',-40);
  assert.match(text(await view.render()),/width="120" height="70"/);
  assert.equal(view.resize().resize(),view);
  assert.match(text(await view.render()),/width="150" height="70"/);
  view.signal('left',-60);
  assert.match(text(await view.dispatch({type:'resize',source:'window'})),/width="150" height="70"/);
  assert.match(text(await view.resize().render()),/width="170" height="70"/);
});

test('resize during a resource pause updates that run and preserves queued signal snapshots',async()=>{
  let started,release;
  const source={...spec,signals:[...spec.signals,{name:'path',value:'a.json'}],data:[{name:'rows',url:{signal:'path'}}]};
  const view=createVegaView(source,{readFile:path=>path==='/a.json'?Promise.resolve(new TextEncoder().encode('[]')):new Promise(resolve=>{release=()=>resolve(new TextEncoder().encode('[]'));started();})});
  await view.render();
  const loading=new Promise(resolve=>{started=resolve;});
  view.signal('left',-40).signal('path','b.json');const first=view.render();await loading;
  assert.equal(view.resize(),view);
  const second=view.signal('left',-60).render();release();
  assert.match(text(await first),/width="150" height="70"/);
  assert.match(text(await second),/width="150" height="70"/);
  assert.equal(view.signal('left'),-60);
  assert.match(text(await view.resize().render()),/width="170" height="70"/);
});

test('resize survives a rejection before native input acceptance',async()=>{
  const failure=new Error('before acceptance');let reject=false;
  const view=createVegaView(spec,{checkBudget(){if(reject)throw failure;}});
  await view.render();view.signal('left',-40);await view.render();
  reject=true;await assert.rejects(view.resize().render(),error=>error===failure);
  reject=false;assert.match(text(await view.render()),/width="150" height="70"/);
  view.signal('left',-60);assert.match(text(await view.render()),/width="150" height="70"/);
});

test('accepted resize is not replayed after an output failure',async()=>{
  const limits={maxOutputBytes:1000000};const view=createVegaView(spec,{limits});
  await view.render();view.signal('left',-40);await view.render();
  limits.maxOutputBytes=1;await assert.rejects(view.resize().render(),/output byte limit/);
  limits.maxOutputBytes=1000000;
  view.signal('left',-60);assert.match(text(await view.render()),/width="150" height="70"/);
});

test('accepted resize survives a host budget stop during loading without replaying accepted signals',async()=>{
  let fail=true,stopped=false;const paths=[],runtime={},reason=new Error('retry load');
  const source={...spec,signals:[...spec.signals,{name:'path',value:'a.json'}],data:[{name:'rows',url:{signal:'path'}}]};
  const view=createVegaView(source,{runtime,checkBudget:()=>{if(stopped)throw reason;},readFile:async path=>{paths.push(path);if(path==='/b.json'&&fail)stopped=true;return new TextEncoder().encode('[]');}});
  await view.render();view.signal('left',-40).signal('path','b.json');
  await assert.rejects(view.resize().render(),error=>error===reason);assert.equal(runtime.inputAccepted,true);fail=false;stopped=false;
  assert.match(text(await view.render()),/width="150" height="70"/);
  assert.deepEqual(paths,['/a.json','/b.json','/b.json']);
  view.signal('left',-60);assert.match(text(await view.render()),/width="150" height="70"/);
});

test('root builtin signals retain raw values and drive padding, background and deferred autosize',async()=>{
  const view=createVegaView({...spec,padding:{signal:'phase ? {left:8,top:9} : 5'},background:'pink',signals:[...spec.signals,{name:'phase',value:0},{name:'background',update:"phase ? 'gold' : 'lime'"}]});
  let svg=text(await view.render());assert.match(svg,/width="120" height="70"/);assert.match(svg,/fill="lime"/);
  assert.equal(view.signal('padding'),5);assert.deepEqual(view.signal('autosize'),{type:'pad'});
  view.signal('phase',1);svg=text(await view.render());assert.match(svg,/width="118" height="69"/);assert.match(svg,/fill="gold"/);
  const padding=view.signal('padding');assert.deepEqual(padding,{left:8,top:9});await view.render();assert.equal(view.signal('padding'),padding);
  view.signal('autosize',{type:'none'});assert.match(text(await view.render()),/width="118" height="69"/);
  assert.match(text(await view.resize().render()),/width="108" height="69"/);
  const restored=createVegaView({...spec,padding:0},{state:view.getState()});assert.deepEqual((await restored.render(),restored.signal('padding')),{left:8,top:9});
});

test('unused cyclic root layout fields are preserved without recursive conversion',async()=>{
  const view=createVegaView(spec);await view.render();const padding={left:8,top:9};padding.unused=padding;
  view.signal('padding',padding);assert.match(text(await view.render()),/width="118" height="69"/);assert.equal(view.signal('padding'),padding);assert.equal(padding.unused,padding);
  const autosize={type:'none'};autosize.unused=autosize;view.signal('autosize',autosize);
  assert.match(text(await view.render()),/width="118" height="69"/);assert.match(text(await view.resize().render()),/width="108" height="69"/);assert.equal(view.signal('autosize'),autosize);
});
