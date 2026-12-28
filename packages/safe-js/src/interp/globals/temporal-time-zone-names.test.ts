import {expect,it} from 'vitest';
import {run} from '../../index.js';

const operations = [
 ['constructor', 'new Temporal.ZonedDateTime(0n,zone)'],
 ['from string', 'Temporal.ZonedDateTime.from(`1970-01-01T00:00[${zone}]`)'],
 ['from fields', 'Temporal.ZonedDateTime.from({year:1970,month:1,day:1,timeZone:zone})'],
 ['withTimeZone', 'new Temporal.ZonedDateTime(0n,"UTC").withTimeZone(zone)'],
 ['instant conversion', 'new Temporal.Instant(0n).toZonedDateTimeISO(zone)'],
 ['instant formatting', 'new Temporal.Instant(0n).toString({timeZone:zone})'],
 ['date conversion', 'new Temporal.PlainDate(1970,1,1).toZonedDateTime(zone)'],
 ['date-time conversion', 'new Temporal.PlainDateTime(1970,1,1).toZonedDateTime(zone)'],
 ['now', 'Temporal.Now.zonedDateTimeISO(zone)'],
 ['relative string', 'new Temporal.Duration(0,0,0,1).total({unit:"hours",relativeTo:`1970-01-01T00:00[${zone}]`})'],
 ['relative fields', 'new Temporal.Duration(0,0,0,1).total({unit:"hours",relativeTo:{year:1970,month:1,day:1,timeZone:zone}})']
] as const;
it.each(operations)('rejects removed and ICU-only timezone names in %s',async(_name,expression)=>{
 expect(await run(`return ['US/Pacific-New','Canada/East-Saskatchewan','SystemV/EST5','systemv/est5','PST'].map(zone=>{try{${expression};return 'accepted'}catch(e){return e.name}});`))
  .toMatchObject({ok:true,returnValue:Array(5).fill('RangeError')});
});
it.each(['UTC','America/Los_Angeles','US/Pacific','Etc/GMT+5','+05:30'])('preserves supported identifier %s',async(zone)=>{
 expect(await run(`const zone=${JSON.stringify(zone)};return [${operations.slice(0,9).map(([,expression])=>`(()=>{${expression};return true})()`).join(',')}];`))
  .toMatchObject({ok:true,returnValue:Array(9).fill(true)});
});
it('rejects an invalid timezone before later field and option getters',async()=>{
 expect(await run(`const log=[];try{Temporal.ZonedDateTime.from({day:1,month:1,timeZone:'US/Pacific-New',get year(){log.push('year');return 1970}},{get overflow(){log.push('overflow')}})}catch(e){log.push(e.name)}
 try{new Temporal.PlainDateTime(1970,1,1).toZonedDateTime('SystemV/EST5',{get disambiguation(){log.push('disambiguation')}})}catch(e){log.push(e.name)}
 try{new Temporal.ZonedDateTime(0n,'Canada/East-Saskatchewan',{})}catch(e){log.push(e.name)}return log;`))
 .toMatchObject({ok:true,returnValue:['RangeError','RangeError','RangeError']});
});
