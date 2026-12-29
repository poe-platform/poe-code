import {expect,it} from 'vitest';
import {run} from '../run.js';

it.each(['pattern','flags'])('resolves the default prototype before %s coercion revokes newTarget',async where=>{
 const source=`let log='';const {proxy,revoke}=Proxy.revocable(function(){},{get(t,k){if(k==='prototype'){log+='t';return null}return t[k]}});const p={toString(){log+='p';${where==='pattern'?'revoke();':''}return 'a'}},f={toString(){log+='f';${where==='flags'?'revoke();':''}return 'g'}};const r=Reflect.construct(RegExp,[p,f],proxy);return [r.source,r.flags,Object.getPrototypeOf(r)===RegExp.prototype,log]`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:['a','g',true,'tpf']});
});

it('reports default-realm lookup failure before converting the pattern or flags',async()=>{
 const source=`let log='';const {proxy,revoke}=Proxy.revocable(function(){},{get(t,k){if(k==='prototype'){log+='t';revoke();return null}return t[k]}});const p={toString(){log+='p';return 'a'}},f={toString(){log+='f';return 'g'}};try{Reflect.construct(RegExp,[p,f],proxy)}catch(e){return [e instanceof TypeError,log]}`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:[true,'t']});
});

it('uses an object prototype without a realm lookup after the getter revokes newTarget',async()=>{
 const source=`let log='';const proto={},r=Proxy.revocable(function(){},{get(t,k){if(k==='prototype'){log+='t';r.revoke();return proto}return t[k]}});const p={toString(){log+='p';return 'a'}};const result=Reflect.construct(RegExp,[p],r.proxy);return [Object.getPrototypeOf(result)===proto,log]`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:[true,'tp']});
});
