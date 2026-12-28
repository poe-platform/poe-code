import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from '../../index.js';

// ICU's supplemental icuzones entries are not IANA Zone or Link identifiers.
const supplemental=['ACT','AET','AGT','ART','AST','BET','BST','CAT','CNT','CST','CTT','EAT','ECT','IET','IST','JST','MIT','NET','NST','PLT','PNT','PRT','PST','SST','VST',
 'US/Pacific-New','Canada/East-Saskatchewan','SystemV/EST5','SystemV/AST4ADT'];
it.each(supplemental.flatMap(zone=>[zone,zone.toLowerCase()]))('rejects non-IANA timezone %s',async(zone)=>{
 expect(await run(`try{new Intl.DateTimeFormat('en',{timeZone:'${zone}'});return 'accepted'}catch(e){return e.name}`)).toMatchObject({ok:true,returnValue:'RangeError'});
});
it.each(['UTC','GMT','EST','MST','HST','CST6CDT','America/New_York','+02:00'])('retains valid timezone %s',async(zone)=>{
 expect(await run(`new Intl.DateTimeFormat('en',{timeZone:'${zone}'});return true;`)).toMatchObject({ok:true,returnValue:true});
});
it.each(['Date','Intl'])('rejects %s after timezone conversion before later option reads across checkpoints',async(kind)=>{
 const source=`let calls=0;const options={timeZone:{toString(){calls++;return 'cst'}},get year(){calls+=10;return 'numeric'}};try{${kind==='Date'?'new Date(0).toLocaleString':'new Intl.DateTimeFormat'}('en',options)}catch(e){return [e.name,calls]}`;
 const expected={ok:true,returnValue:['RangeError',1]};
 expect(await run(source)).toMatchObject(expected);
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<130;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
