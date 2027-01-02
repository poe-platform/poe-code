import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView,renderVega} from '../dist/index.js';
import cases from './render-precision-reference.json' with {type:'json'};

function pathSpec(literal){
  return {width:80,height:60,padding:0,autosize:'none',
    signals:[{name:'literal',value:literal}],
    marks:[{type:'path',encode:{update:{path:{signal:'literal'},
      fill:{value:null},stroke:{value:'#d92f87'},strokeWidth:{value:1}}}}]};
}

for(const {name,source,control,style} of cases){
  test('literal SVG precision: '+name,async()=>{
    const sourceSpec=pathSpec(source),controlSpec=pathSpec(control);
    const view=createVegaView(sourceSpec,{style});
    const first=await view.render();
    assert.equal(view.signal('literal'),source);
    assert.ok(new TextDecoder().decode(first).includes('d="'+source+'"'));
    const differences=[];
    for(const format of ['png','pdf']){
      const actual=await renderVega(sourceSpec,{style,format,state:view.getState()});
      const expected=await renderVega(controlSpec,{style,format});
      if(!Buffer.from(actual).equals(Buffer.from(expected)))differences.push(format);
      if(format==='pdf')assert.equal(new TextDecoder().decode(actual).includes('/Subtype /Image'),false);
    }
    assert.equal(view.signal('literal'),source);
    assert.equal(sourceSpec.signals[0].value,source);
    assert.deepEqual(await view.render(),first);
    assert.deepEqual(differences,[]);
  });
}

test('public path bounds keep numeric syntax and range failures hard and recover the same view',async()=>{
  const valid='M10 10L30 10';
  const view=createVegaView(pathSpec(valid));
  const first=await view.render();
  // Public f64 bounds reject these before the private SVG numeric-prefix decoder.
  // Direct SVG prefix acceptance does not extend the public path grammar.
  for(const literal of ['M10 10L30 10L1e+ 20L60 20','M10 10L30 10L1e39 20L60 20']){
    for(const format of ['svg','png','pdf']){
      await assert.rejects(renderVega(pathSpec(literal),{format}),{message:'invalid SVG path number'});
    }
    view.signal('literal',literal);
    await assert.rejects(view.render(),{message:'invalid SVG path number'});
    assert.equal(view.signal('literal'),literal);
    view.signal('literal',valid);
    assert.deepEqual(await view.render(),first);
    assert.equal(view.signal('literal'),valid);
  }
});

test('literal path updates recover on the same view after an operation limit',async()=>{
  const limits={maxOperations:1_000_000};
  const view=createVegaView(pathSpec('M10 10L30 10'),{limits});
  await view.render();
  const literal='M10 10L40 10';
  limits.maxOperations=256;
  view.signal('literal',literal);
  await assert.rejects(view.render(),{message:'Vega operation limit exceeded'});
  limits.maxOperations=1_000_000;
  const recovered=await view.render();
  assert.equal(view.signal('literal'),literal);
  assert.ok(new TextDecoder().decode(recovered).includes('d="'+literal+'"'));
  assert.deepEqual(await view.render(),recovered);
});
