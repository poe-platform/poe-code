import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView,renderVega} from '../dist/index.js';

test('SVG text spacing collapses in PNG and PDF without changing retained text',async()=>{
  for(const style of ['native','handwritten']){
    const spec={width:320,height:80,signals:[{name:'label',value:'[      EUR0,0000000000000000!]'}],marks:[{type:'text',encode:{update:{text:{signal:'label'},x:{value:10},y:{value:40},fontSize:{value:16}}}}]};
    const view=createVegaView(spec,{style});
    const first=await view.render();
    assert.equal(view.signal('label'),'[      EUR0,0000000000000000!]');
    assert(new TextDecoder().decode(first).includes('[      EUR0,0000000000000000!]'));
    const control=structuredClone(spec);
    control.signals[0].value='[ EUR0,0000000000000000!]';
    for(const format of ['png','pdf']){
      assert.deepEqual(await renderVega(spec,{style,format}),await renderVega(control,{style,format}),style+' '+format);
    }
    assert.equal(view.signal('label'),'[      EUR0,0000000000000000!]');
    assert.deepEqual(await view.render(),first);
  }
});
