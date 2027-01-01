import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

const constructors = [
  {name: "WeakRef", argument: "target", check: "WeakRef.prototype.deref.call(result) === target"},
  {name: "FinalizationRegistry", argument: "() => {}", check: "FinalizationRegistry.prototype.unregister.call(result, target) === false"}
];

it.each(constructors.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "finishes $name construction with a long prototype chain in bounded $mode slices", async ({name, argument, check, mode}) => {
    const source = `
      const target = {}; let proto = ${name}.prototype;
      for (let i = 0; i < 60; i++) proto = Object.create(proto);
      function Derived() {} Derived.prototype = proto;
      mark();
      const result = Reflect.construct(${name}, [${argument}], Derived);
      ${mode === "module" ? "export const answer =" : "return"} [Object.getPrototypeOf(result) === proto, ${check}];
    `;
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const entered = Promise.withResolvers<void>();
    const original = run(source, {...options, bindings: {mark: () => entered.resolve()}});
    try {
      await entered.promise;
      await original.pause();
      let snapshot = JSON.parse(await dump(original));
      const mark = vi.fn(() => {throw new Error("Repeated completed prefix");});
      let result;
      for (let slice = 0; slice < 8; slice++) {
        const task = run(source, {...options, snapshot, bindings: {mark}, budget: new Budget({maxSteps: 40})});
        try {result = await task; break;}
        catch (error) {expect(error).toMatchObject({budget: "steps"});}
        snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
        expect(snapshot.execution ?? snapshot.moduleGraph).toBeDefined();
      }
      expect(result).toMatchObject({ok: true});
      expect(mode === "module" ? result!.returnValue.answer : result!.returnValue).toEqual([true, true]);
      expect(mark).not.toHaveBeenCalled();
    } finally {
      original.resume();
      const result = await original;
      expect(result).toMatchObject({ok: true});
      expect(mode === "module" ? result.returnValue.answer : result.returnValue).toEqual([true, true]);
    }
  }
);

it.each(constructors.flatMap(entry => [false, true].map(classicScripts => ({...entry, classicScripts}))))(
  "finishes $name construction with a long prototype chain in realm slices (classic=$classicScripts)", async ({name, argument, check, classicScripts}) => {
    const source = `
      var target = {}, proto = ${name}.prototype;
      for (var i = 0; i < 60; i++) proto = Object.create(proto);
      function Derived() {} Derived.prototype = proto;
      mark();
      var result = Reflect.construct(${name}, [${argument}], Derived);
    `;
    const read = `${classicScripts ? "" : "return "}[Object.getPrototypeOf(result) === proto, ${check}];`;
    const entered = Promise.withResolvers<void>();
    const original = createRealm({classicScripts, bindings: {mark: () => entered.resolve()}});
    const evaluation = original.evaluate(source);
    try {
      await entered.promise;
      await original.pause();
      let snapshot = JSON.parse(await dump(original));
      const mark = vi.fn(() => {throw new Error("Repeated completed prefix");});
      let result;
      for (let slice = 0; slice < 8; slice++) {
        const realm = createRealm({snapshot, bindings: {mark}, budget: new Budget({maxSteps: 40})});
        try {
          result = await realm.evaluate("");
          snapshot = JSON.parse(await dump(realm));
          break;
        }
        catch (error) {
          expect(error).toMatchObject({budget: "steps"});
          snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
          expect(snapshot.execution).toBeDefined();
        } finally {await realm.close();}
      }
      expect(result).toMatchObject({ok: true});
      const restored = createRealm({snapshot, bindings: {mark}});
      try {expect(await restored.evaluate(read)).toMatchObject({ok: true, returnValue: [true, true]});}
      finally {await restored.close();}
      expect(mark).not.toHaveBeenCalled();
    } finally {
      original.resume();
      expect(await evaluation).toMatchObject({ok: true});
      expect(await original.evaluate(read)).toMatchObject({ok: true, returnValue: [true, true]});
      await original.close();
    }
  }
);
