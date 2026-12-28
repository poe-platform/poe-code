import {expect,it} from 'vitest';
import {run} from '../../run.js';

it.each(['ka','kf','kr','ks','kv','zz'])('preserves the unaliased yes type for %s',async key=>{
  expect(await run(`return Intl.getCanonicalLocales('und-u-${key}-yes');`)).toMatchObject({ok:true,returnValue:[`und-u-${key}-yes`]});
});
it.each(['kb','kc','kh','kk','kn'])('canonicalizes the boolean alias for %s',async key=>{
  expect(await run(`return Intl.getCanonicalLocales('und-u-${key}-yes');`)).toMatchObject({ok:true,returnValue:[`und-u-${key}`]});
});
it.each([
 ['EN-u-KF-YES-ka-yes','en-u-ka-yes-kf-yes'],
 ['en-u-attr-kf-yes-kn-yes-x-tag','en-u-attr-kf-yes-kn-x-tag'],
 ['en-u-kf-yes-kf-upper','en-u-kf-yes'],
 ['en-u-kf-upper-kf-yes','en-u-kf-upper'],
 ['en-x-u-ka-yes','en-x-u-ka-yes'],
 ['en-u-kf-yes-foo','en-u-kf-yes-foo'],
 ['en-u-ka-true','en-u-ka']
])('preserves extension boundaries and first keyword in %s',async(input,expected)=>{
 expect(await run(`return Intl.getCanonicalLocales('${input}');`)).toMatchObject({ok:true,returnValue:[expected]});
});
