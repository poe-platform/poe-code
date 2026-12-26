import {expect, it} from "vitest";
import {createRealm, dump} from "../index.js";

const refusedWrites = [
  ["non-extensible receiver", "const base={};", "Object.preventExtensions(object);"],
  ["inherited non-writable data", 'const base={};Object.defineProperty(base,"x",{value:1});', ""],
  ["inherited getter without setter", "const base={get x(){return 1}};", ""],
  ["receiver non-writable data", "const base={x:1};", 'Object.defineProperty(object,"x",{value:7});'],
  ["receiver accessor", "const base={x:1};", 'Object.defineProperty(object,"x",{set(){calls++}});']
] as const;

for (const strict of [false, true]) {
  const directive = strict ? '"use strict";' : "";
  it.each(refusedWrites)(`preserves [[Set]] failure for %s (strict=${strict})`, async (_name, base, receiver) => {
    const source = `${directive}${base}
      let calls=0;
      const object={__proto__:base,write(){return super.x=9}};
      ${receiver}
      let outcome;
      try {outcome=object.write();} catch(error) {outcome=error.name;}
      [outcome,calls];`;
    const realm = createRealm({classicScripts: true});
    try {
      // A failed [[Set]] is silent for a sloppy reference and throws for a strict one.
      expect(await realm.evaluate(source))
        .toMatchObject({ok: true, returnValue: [strict ? "TypeError" : 9, 0]});
    } finally {await realm.close();}
  });

  it(`propagates setter exceptions in ${strict ? "strict" : "sloppy"} super assignments`, async () => {
    const source = `${directive}const reason={};const base={set x(value){throw reason}};
      const object={__proto__:base,write(){super.x=9}};
      let same=false;try{object.write()}catch(error){same=error===reason}same;`;
    const realm = createRealm({classicScripts: true});
    try {expect(await realm.evaluate(source)).toMatchObject({ok: true, returnValue: true});}
    finally {await realm.close();}
  });

  it(`rejects a null super base in ${strict ? "strict" : "sloppy"} code`, async () => {
    const source = `${directive}const object={__proto__:null,write(){super.x=9}};
      let outcome;try{object.write()}catch(error){outcome=error.name}outcome;`;
    const realm = createRealm({classicScripts: true});
    try {expect(await realm.evaluate(source)).toMatchObject({ok: true, returnValue: "TypeError"});}
    finally {await realm.close();}
  });

  it(`respects a module namespace super base (strict=${strict})`, async () => {
    const source = `${directive}async function main(){const base=await import("base");
      const object={__proto__:base,write(){return super.x=9}};
      let outcome;try{outcome=object.write()}catch(error){outcome=error.name}
      return [outcome,base.x,Object.hasOwn(object,"x")];} main();`;
    const realm = createRealm({classicScripts: true, modules: {base: {x: 1}}});
    try {
      const result = await realm.evaluate(source);
      expect(result.ok).toBe(true);
      if (result.ok) expect(await result.returnValue).toEqual([strict ? "TypeError" : 9, 1, false]);
    } finally {await realm.close();}
  });

  it(`keeps super update strictness and home identity after restore (strict=${strict})`, async () => {
    let realm = createRealm({classicScripts: true});
    try {
      await realm.evaluate(`${directive}let calls=0;
        const object={__proto__:{x:4},write(){return super.x++}};
        Object.defineProperty(object,"x",{set(){calls++}});void 0;`);
      const source = 'let outcome;try{outcome=object.write()}catch(error){outcome=error.name}[outcome,calls];';
      const snapshot = JSON.parse(await dump(realm));
      expect(await realm.evaluate(source)).toMatchObject({ok: true, returnValue: [strict ? "TypeError" : 4, 0]});
      await realm.close();
      realm = createRealm({snapshot});
      expect(await realm.evaluate(source)).toMatchObject({ok: true, returnValue: [strict ? "TypeError" : 4, 0]});
    } finally {await realm.close();}
  });
}
