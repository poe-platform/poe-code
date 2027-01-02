import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './projection-line-clip-reference.json' with {type:'json'};

test('projection clips retained line updates before adaptive subdivision',async()=>{
  for(const [name,property]of [['clip-angle','clipAngle'],['type','type']]){
    const states=fixture.filter(row=>row.name.startsWith(name+'/')),first=states[0];
    const view=createVegaView({width:300,height:200,padding:0,autosize:'none',signals:[
      {name:'option',value:first.projection[property]},
      {name:'paths',update:"pluck(data('shapes'),'path')"}
    ],projections:[{...first.projection,[property]:{signal:'option'}}],
    data:[{name:'shapes',values:[first.geometry],transform:[{type:'geopath',projection:'p'}]}],
    marks:[{type:'path',from:{data:'shapes'},encode:{update:{path:{field:'path'},stroke:{value:'blue'}}}}]});
    for(const row of states){
      view.signal('option',row.projection[property]);
      const svg=new TextDecoder().decode(await view.render());
      assert.deepEqual(view.signal('paths'),[row.path],row.name);
      assert.ok(svg.includes(`d="${row.path}"`),row.name);
    }
  }
});

test('geopath preserves null for fully clipped geometry',async()=>{
  for(const row of fixture.filter(row=>row.path===null||row.name==='visible')){
    const view=createVegaView({signals:[{name:'paths',update:"pluck(data('shapes'),'path')"}],
      projections:[row.projection],data:[{name:'shapes',values:[row.geometry],transform:[{type:'geopath',projection:'p'}]}]});
    await view.render();
    assert.deepEqual(view.signal('paths'),[row.path],row.name);
  }
});
