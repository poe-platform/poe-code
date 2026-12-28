import {expect,it} from 'vitest';
import {run,dump,type RunSnapshot} from '../../index.js';

it.each([
 ['tag',`return new Intl.Locale('en-u-ka-yes').toString();`,'en-u-ka-yes'],
 ['locale-list input',`return Intl.getCanonicalLocales(new Intl.Locale('en-u-ka-yes'));`,['en-u-ka-yes']],
 ['maximize',`return new Intl.Locale('en-u-ka-yes').maximize().toString();`,'en-Latn-US-u-ka-yes'],
 ['minimize',`return new Intl.Locale('en-Latn-US-u-ka-yes').minimize().toString();`,'en-u-ka-yes'],
 ['copy and language override',`return new Intl.Locale(new Intl.Locale('en-u-ka-yes'),{region:'GB'}).toString();`,'en-GB-u-ka-yes'],
 ['option replaces keyword',`return new Intl.Locale('en-u-kf-yes',{caseFirst:'upper'}).toString();`,'en-u-kf-upper'],
 ['calendar option',`const l=new Intl.Locale('en',{calendar:'yes'});return [l.toString(),l.calendar,l.getCalendars()];`,['en-u-ca-yes','yes',['yes']]],
 ['calendar getter',`return new Intl.Locale('en-u-ca-yes').calendar;`,'yes'],
 ['collation getter',`return new Intl.Locale('en-u-co-yes').collation;`,'yes'],
 ['hourCycle getter',`return new Intl.Locale('en-u-hc-yes').hourCycle;`,'yes'],
 ['caseFirst getter',`return new Intl.Locale('en-u-kf-yes').caseFirst;`,'yes'],
 ['numberingSystem getter',`return new Intl.Locale('en-u-nu-yes').numberingSystem;`,'yes'],
 ['firstDayOfWeek getter',`return new Intl.Locale('en-u-fw-yes').firstDayOfWeek;`,'yes'],
 ['empty keyword lists',`const l=new Intl.Locale('en-u-ca-co-hc-nu');return [l.getCalendars(),l.getCollations(),l.getHourCycles(),l.getNumberingSystems()];`,[[''],[''],[''],['']]],
 ['empty keywords',`const l=new Intl.Locale('en-u-ca-co-hc-kf-kn-nu');return [l.calendar,l.collation,l.hourCycle,l.caseFirst,l.numeric,l.numberingSystem];`,['','','','',true,'']],
 ['boolean alias',`const l=new Intl.Locale('en-u-kn-yes');return [l.toString(),l.numeric];`,['en-u-kn',true]]
] as const)('preserves Locale %s per current specification',async(_name,source,returnValue)=>{
 expect(await run(source)).toMatchObject({ok:true,returnValue});
});

it('preserves canonical Locale state through repeated restoration',async()=>{
 const source=`const l=new Intl.Locale('en-u-ca-yes-ka-yes');await 0;return [l.toString(),l.calendar,l.maximize().toString()];`;
 const task=run(source);
 const snapshot:RunSnapshot=JSON.parse(await dump(task));
 const expected={ok:true,returnValue:['en-u-ca-yes-ka-yes','yes','en-Latn-US-u-ca-yes-ka-yes']};
 expect(await task).toMatchObject(expected);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});
