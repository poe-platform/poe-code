import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './projection-precision-reference.json' with {type:'json'};

test('retained projection precision uses its magnitude while zero disables subdivision',async()=>{
  for(const type of ['equirectangular','orthographic','mercator']){
    const states=fixture.filter(row=>row.projection.type===type),first=states[0];
    const view=createVegaView({signals:[{name:'precision',value:first.projection.precision},
      {name:'paths',update:"pluck(data('shapes'),'path')"}],
    projections:[{...first.projection,precision:{signal:'precision'}}],
    data:[{name:'shapes',values:[first.geometry],transform:[{type:'geopath',projection:'p'}]}]});
    for(const row of states){
      view.signal('precision',row.projection.precision);
      await view.render();
      assert.deepEqual(view.signal('paths'),[row.path],row.name);
    }
  }
});
