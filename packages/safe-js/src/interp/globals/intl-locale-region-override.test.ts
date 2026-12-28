import {expect,it} from 'vitest';
import {run,dump,type RunSnapshot} from '../../index.js';

it.each([
 ['en-GB-u-rg-840zzzz',['h12']],
 ['en-US-u-rg-suzzzz',['h23']],
 ['en-US-u-rg-gbzzzz',['h23']]
])('canonicalizes region overrides for %s',async(tag,cycles)=>{
 expect(await run(`return new Intl.Locale('${tag}').getHourCycles();`)).toMatchObject({ok:true,returnValue:cycles});
});

it.each([
 ['world hour cycle',`return new Intl.Locale('en-GB-u-rg-001zzzz').getHourCycles();`,['h12']],
 ['Latin American hour cycle',`return new Intl.Locale('en-GB-u-rg-419zzzz').getHourCycles();`,['h12']],
 ['world week data',`return new Intl.Locale('en-US-u-rg-001zzzz').getWeekInfo();`,{firstDay:1,weekend:[6,7]}],
 ['world calendar data',`return new Intl.Locale('th-TH-u-rg-001zzzz').getCalendars();`,['gregory']],
 ['missing macroregion hour data',`return new Intl.Locale('en-US-u-rg-150zzzz').getHourCycles();`,['h12']],
 ['missing macroregion week data',`return new Intl.Locale('en-US-u-rg-150zzzz').getWeekInfo();`,{firstDay:7,weekend:[6,7]}],
 ['missing Latin American week data',`return new Intl.Locale('en-US-u-rg-419zzzz').getWeekInfo();`,{firstDay:7,weekend:[6,7]}],
 ['world priority over subdivision',`return new Intl.Locale('en-u-sd-gbeng-rg-001zzzz').getHourCycles();`,['h12']],
 ['world subdivision suffix',`return new Intl.Locale('en-US-u-rg-001abc').getWeekInfo();`,{firstDay:1,weekend:[6,7]}],
 ['unknown override preserves US',`return new Intl.Locale('en-US-u-rg-zzzzzz').getHourCycles();`,['h12']],
 ['private extension',`return new Intl.Locale('en-GB-x-u-rg-840zzzz').getHourCycles();`,['h23']],
 ['calendars',`return new Intl.Locale('en-u-rg-764zzzz').getCalendars();`,['buddhist','gregory']],
 ['week info',`return new Intl.Locale('en-GB-u-rg-840zzzz').getWeekInfo();`,{firstDay:7,weekend:[6,7]}],
 ['explicit hour cycle',`return new Intl.Locale('en-GB-u-rg-840zzzz-hc-h24').getHourCycles();`,['h24']],
 ['subdivision fallback',`return new Intl.Locale('en-u-sd-gbeng-rg-840zzzz').getHourCycles();`,['h12']],
 ['unknown override',`return new Intl.Locale('en-GB-u-rg-zzzzzz').getHourCycles();`,['h23']],
 ['invalid suffix',`return new Intl.Locale('en-GB-u-rg-840zzzzz').getHourCycles();`,['h23']]
] as const)('applies canonical region overrides to %s',async(_name,source,returnValue)=>{
 expect(await run(source)).toMatchObject({ok:true,returnValue});
});

it('keeps transformed and Unicode extension fields separate',async()=>{
 const source=`const l=new Intl.Locale('en-GB-t-rg-840zzzz-u-rg-840zzzz');return [l.getHourCycles(),l.toString()];`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:[['h12'],'en-GB-t-rg-840zzzz-u-rg-840zzzz']});
});

it('preserves region overrides without changing the stored locale across restores',async()=>{
 const source=`const l=new Intl.Locale('en-GB-u-rg-840zzzz');await 0;return [l.getHourCycles(),l.region,l.toString()];`;
 const task=run(source);
 const snapshot:RunSnapshot=JSON.parse(await dump(task));
 const expected={ok:true,returnValue:[['h12'],'GB','en-GB-u-rg-840zzzz']};
 expect(await task).toMatchObject(expected);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});
