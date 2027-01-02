import test from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';

test('scale gradients update with palettes and dynamic scale names',async()=>{
  const view=createVegaView({width:120,height:20,signals:[
    {name:'palette',value:['red','blue']},
    {name:'chosen',value:'a'},
    {name:'gradientValue',update:"gradient('a',null,null,2)"}
  ],scales:[
    {name:'a',domain:[0,1],range:{signal:'palette'}},
    {name:'b',domain:[0,1],range:['green','black']}
  ],marks:[{type:'rect',encode:{update:{width:{value:120},height:{value:20},fill:{gradient:{signal:'chosen'},start:[0,0],stop:[1,0],count:2}}}}]});
  let svg=new TextDecoder().decode(await view.render());
  assert.match(svg,/stop-color="rgb\(255, 0, 0\)"/);
  assert.equal(view.signal('gradientValue').stops[0].color,'rgb(255, 0, 0)');
  view.signal('palette',['white','black']);
  svg=new TextDecoder().decode(await view.render());
  assert.match(svg,/stop-color="rgb\(255, 255, 255\)"/);
  assert.equal(view.signal('gradientValue').stops[0].color,'rgb(255, 255, 255)');
  view.signal('chosen','b');
  svg=new TextDecoder().decode(await view.render());
  assert.match(svg,/stop-color="rgb\(0, 128, 0\)"/);
  assert.equal(view.signal('gradientValue').stops[0].color,'rgb(255, 255, 255)');
});
