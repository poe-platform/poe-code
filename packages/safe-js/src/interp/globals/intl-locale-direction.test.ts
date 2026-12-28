import {expect,it} from 'vitest';
import {run,dump,type RunSnapshot} from '../../index.js';

it.each([
 ['en','ltr'],['ar','rtl'],['ja','ltr'],['zh-Hans','ltr'],['en-Hebr','rtl'],
 ['abcdefgh',undefined],['tlh',undefined],['und-Aaaa',undefined],['ar-Qaaq',undefined],
 ['und-Zyyy',undefined],['und-Zinh',undefined],['und-Zzzz',undefined],['und-Brai',undefined],
 ['ar-Zxxx',undefined],['ur-Aran',undefined]
])('uses script direction metadata for %s',async(tag,direction)=>{
 expect(await run(`return new Intl.Locale('${tag}').getTextInfo().direction;`)).toMatchObject({ok:true,returnValue:direction});
});

it.each([['ar','rtl'],['en-Brai',undefined]])('preserves direction and result properties after restoring %s',async(tag,direction)=>{
 const source=`const l=new Intl.Locale('${tag}');await 0;const info=l.getTextInfo();return [info.direction,Object.keys(info),Object.getPrototypeOf(info)===Object.prototype];`;
 const task=run(source);
 const snapshot:RunSnapshot=JSON.parse(await dump(task));
 const expected={ok:true,returnValue:[direction,['direction'],true]};
 expect(await task).toMatchObject(expected);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});
