import {expect,it} from 'vitest';
import {dump,run,type RunSnapshot} from '../../index.js';

it.each([
 ['numeric calendar region',`return new Intl.Locale('en-u-sd-764abc').getCalendars();`,['buddhist','gregory']],
 ['obsolete week region',`return new Intl.Locale('en-u-sd-suzzzz').getWeekInfo();`,{firstDay:1,weekend:[6,7]}],
 ['explicit region',`return new Intl.Locale('en-US-u-sd-764abc').getCalendars();`,['gregory']],
 ['override priority',`return new Intl.Locale('en-u-sd-764abc-rg-uszzzz').getCalendars();`,['gregory']],
 ['calendar priority',`return new Intl.Locale('en-u-sd-764abc-ca-iso8601').getCalendars();`,['iso8601']],
 ['first-day priority',`return new Intl.Locale('en-u-sd-suzzzz-fw-fri').getWeekInfo();`,{firstDay:5,weekend:[6,7]}],
 ['invalid subdivision',`return new Intl.Locale('en-u-sd-764zzzzz').getCalendars();`,['gregory']]
] as const)('uses the canonical subdivision for %s',async(_name,source,returnValue)=>{
 expect(await run(source)).toMatchObject({ok:true,returnValue});
});

it('preserves subdivision query results and the original tag across restores',async()=>{
 const source=`const l=new Intl.Locale('en-u-sd-764abc');await 0;return [l.getCalendars(),l.region,l.toString()];`;
 const task=run(source),snapshot:RunSnapshot=JSON.parse(await dump(task));
 const expected={ok:true,returnValue:[['buddhist','gregory'],undefined,'en-u-sd-764abc']};
 expect(await task).toMatchObject(expected);
 for(let i=0;i<2;i++)expect(await run(source,{snapshot})).toMatchObject(expected);
});
