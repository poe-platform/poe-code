import {expect, it} from "vitest";
import {run} from "../../run.js";

it("preserves the safe integer length when replacing two terminal entries", async () => {
  expect(await run(`const n=Number.MAX_SAFE_INTEGER;const a={length:n};const r=Array.prototype.splice.call(a,-2,2,'x','y');return [r.length,a.length,a[n-2],a[n-1]]`))
    .toMatchObject({ok: true, returnValue: [2,Number.MAX_SAFE_INTEGER,"x","y"]});
});

it.each(["splice", "toSpliced"])("rejects %s length overflow before allocation or property access", async method => {
  expect(await run(`const a=new Proxy({length:Number.MAX_SAFE_INTEGER},{get(t,k,r){if(k!=='length')throw 'read';return Reflect.get(t,k,r)},has(){throw 'has'},set(){throw 'set'}});try{Array.prototype.${method}.call(a,0,1,'x','y')}catch(e){return e instanceof TypeError}`))
    .toMatchObject({ok: true, returnValue: true});
});

it("moves the last entry exactly when shrinking a near-limit receiver", async () => {
  expect(await run(`const n=Number.MAX_SAFE_INTEGER;const a={length:n,[n-1]:'tail'};const r=Array.prototype.splice.call(a,-5,4,'a','b','c');return [r.length,a.length,a[n-2],a[n-3]]`))
    .toMatchObject({ok: true, returnValue: [4,Number.MAX_SAFE_INTEGER-1,"tail","c"]});
});
