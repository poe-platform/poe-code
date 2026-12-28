import {expect,it} from 'vitest';
import {run,dump,type RunSnapshot} from '../../index.js';

it.each([
 ['en-u-sd-gbeng',['h23']],
 ['en-u-sd-826eng',['h23']],
 ['en-u-sd-sux',['h23']],
 ['en-u-sd-gb12345',['h12']],
 ['en-u-sd-gbeng-foo',['h12']],
 ['en-u-sd-12abc',['h12']],
 ['en-u-sd-usca',['h12']],
 ['en-US-u-sd-gbeng',['h12']],
 ['en-u-sd-gbeng-rg-uszzzz',['h12']],
 ['en-US-u-sd-usca-rg-gbzzzz',['h23']],
 ['en-u-sd-gbeng-hc-h24',['h24']]
])('uses current region preference for %s',async(tag,cycles)=>{
 expect(await run(`return new Intl.Locale('${tag}').getHourCycles();`)).toMatchObject({ok:true,returnValue:cycles});
});

it('preserves the stored locale and region preference across restoration',async()=>{
 const source=`const l=new Intl.Locale('en-u-sd-gbeng');await 0;return [l.getHourCycles(),l.region,l.toString()];`;
 const task=run(source);
 const snapshot:RunSnapshot=JSON.parse(await dump(task));
 const expected={ok:true,returnValue:[['h23'],undefined,'en-u-sd-gbeng']};
 expect(await task).toMatchObject(expected);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});
