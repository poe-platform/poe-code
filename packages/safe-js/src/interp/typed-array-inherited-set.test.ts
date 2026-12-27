import { expect, it } from "vitest";
import { run } from "../run.js";

it.each(["Uint8Array", "BigInt64Array"].flatMap(type => [false, true].map(strict => ({type, strict}))))(
  "stops inherited $type invalid-index assignment (strict=$strict)", async ({type, strict}) => {
    expect(await run(`
      ${strict ? '"use strict";' : ''}
      const typed = new ${type}(1);
      let traps = 0;
      const value = { valueOf() { throw "coercion"; } };
      const plain = Object.create(typed);
      const proxy = new Proxy(Object.create(typed), {
        defineProperty() { traps++; throw "definition"; }
      });
      const sealed = Object.preventExtensions(Object.create(typed));
      const array = []; Object.setPrototypeOf(array, typed);
      const string = new String(""); Object.setPrototypeOf(string, typed);
      for (const key of [1, 1.5, -1]) {
        Object.defineProperty(${type}.prototype, key, {
          get() { throw "get"; }, set() { throw "set"; }, configurable: true
        });
        for (const receiver of [plain, proxy, sealed, array, string]) {
          receiver[key] = value;
          if (Object.hasOwn(receiver, key)) throw "own property";
        }
      }
      return [traps, array.length];
    `, {script: {strict: false}})).toMatchObject({ok: true, returnValue: [0, 0]});
  }
);
