import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run, defineExtension, type RunSnapshot} from "./index.js";

it.each([
  {classicScripts: false, expression: "42", expected: 42},
  {classicScripts: true, expression: "42", expected: 42},
  {classicScripts: false, expression: "/a/.source", expected: "a"},
  {classicScripts: true, expression: "/a/.source", expected: "a"}
])("recovers initial source preparation (classic=$classicScripts, source=$expression)", async ({classicScripts, expression, expected}) => {
  const realm = createRealm({classicScripts, budget: new Budget({maxSteps: 1})});
  try {
    await expect(realm.evaluate(`globalThis.answer = ${expression};`)).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    const restored = createRealm({snapshot});
    try {
      expect(await restored.evaluate(classicScripts ? "answer;" : "return answer;"))
        .toMatchObject({ok: true, returnValue: expected});
    } finally {await restored.close();}
  } finally {await realm.close();}
});


it.each([false, true])("preserves prior realm work during preparation (classic=%s)", async classicScripts => {
  const mark = vi.fn();
  const budget = new Budget({maxSteps: 100});
  const realm = createRealm({classicScripts, bindings: {mark}, budget});
  try {
    expect(await realm.evaluate("globalThis.answer = 40; mark();")).toMatchObject({ok: true});
    await expect(realm.evaluate("globalThis.answer += /" + "a".repeat(200) + "/.source.length;"))
      .rejects.toMatchObject({budget: "steps"});
    const text = await dump(realm, {onFailure: "checkpoint"});
    const snapshot = JSON.parse(text);
    for (let fork = 0; fork < 2; fork++) {
      const restored = createRealm({snapshot, bindings: {mark}});
      try {
        expect(await restored.evaluate(classicScripts ? "answer;" : "return answer;"))
          .toMatchObject({ok: true, returnValue: 240});
      } finally {await restored.close();}
      expect(JSON.stringify(snapshot)).toBe(JSON.stringify(JSON.parse(text)));
    }
    expect(mark).toHaveBeenCalledOnce();
  } finally {await realm.close();}
});

it.each([false, true])("resumes syntax validation before host setup (classic=%s)", async classicScripts => {
  const effects: string[] = [];
  const extension = defineExtension({manifest: {version: 1, name: "probe", globals: ["mark"]}, setup() {
    effects.push("setup");
    return {globals: {mark: () => effects.push("guest")}};
  }});
  const bindings = {get input() {effects.push("input"); return 1;}};
  const realm = createRealm({classicScripts, extensions: [extension], bindings, budget: new Budget({maxSteps: 1})});
  try {
    await expect(realm.evaluate("mark(); if (false) { /(/; }", {filename: "broken.js"})).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    const restored = createRealm({snapshot, extensions: [extension], bindings});
    try {await expect(restored.evaluate("42;")).rejects.toMatchObject({filename: "broken.js"});}
    finally {await restored.close();}
    expect(effects).toEqual([]);
  } finally {await realm.close();}
});

it.each([false, true])("crosses preparation, input and execution budget slices (classic=%s)", async classicScripts => {
  const mark = vi.fn();
  const input = vi.fn(() => 42);
  const source = "mark(); globalThis.answer = input + /ab/.source;";
  let snapshot: RunSnapshot | undefined;
  for (let slice = 0; slice < 50; slice++) {
    const realm = createRealm({classicScripts, snapshot, budget: new Budget({maxSteps: 8}), bindings: {mark, get input() {return input();}}});
    try {
      try {
        if (snapshot === undefined) await realm.evaluate(source);
        const completed = JSON.parse(await dump(realm));
        const restored = createRealm({snapshot: completed, bindings: {mark, get input() {return input();}}});
        try {
          expect(await restored.evaluate(classicScripts ? "answer;" : "return answer;"))
            .toMatchObject({ok: true, returnValue: "42ab"});
        } finally {await restored.close();}
        expect(mark).toHaveBeenCalledOnce();
        expect(input).toHaveBeenCalledOnce();
        return;
      } catch (error) {expect(error).toMatchObject({budget: "steps"});}
      snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    } finally {await realm.close();}
  }
  throw new Error("Realm source preparation did not finish across budget slices.");
});


it.each(["filename", "source", "compilation"])("rejects malformed preparation %s before extension setup", async field => {
  const realm = createRealm({classicScripts: true, budget: new Budget({maxSteps: 1})});
  try {
    await expect(realm.evaluate("globalThis.answer = 42;")).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    const preparation = snapshot.sourcePreparation.kind === "ref"
      ? snapshot.heap[snapshot.sourcePreparation.id].entries : snapshot.sourcePreparation;
    preparation[field] = 42;
    const setup = vi.fn(() => ({}));
    const extension = defineExtension({manifest: {version: 1, name: "probe"}, setup});
    const restored = createRealm({snapshot, extensions: [extension]});
    try {await expect(restored.evaluate("42;")).rejects.toThrow();}
    finally {await restored.close();}
    expect(setup).not.toHaveBeenCalled();
  } finally {await realm.close();}
});

it("preserves the filename used by later imports from prepared source", async () => {
  const sourceResolver = vi.fn(() => ({id: "resolved", source: "export const value = 42;"}));
  const realm = createRealm({sourceResolver, budget: new Budget({maxSteps: 1})});
  try {
    await expect(realm.evaluate("globalThis.load = () => import('./value'); globalThis.pattern = /a/.source;", {filename: "entry.js"}))
      .rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    const restored = createRealm({snapshot, sourceResolver});
    try {expect(await restored.evaluate("return (await load()).value + pattern;")).toMatchObject({ok: true, returnValue: "42a"});}
    finally {await restored.close();}
    expect(sourceResolver).toHaveBeenCalledWith("./value", "entry.js", expect.anything());
  } finally {await realm.close();}
});

it.each([false, true])("keeps a throw reached after source recovery fatal (classic=%s)", async classicScripts => {
  const realm = createRealm({classicScripts, budget: new Budget({maxSteps: 1})});
  try {
    await expect(realm.evaluate("/a/; throw new Error('failed');")).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    const mark = vi.fn();
    const restored = createRealm({snapshot, bindings: {mark}});
    try {await expect(restored.evaluate("mark();")).rejects.toThrow("failed");}
    finally {await restored.close();}
    expect(mark).not.toHaveBeenCalled();
  } finally {await realm.close();}
});

it("rejects a mismatched saved compiler grammar before setup", async () => {
  const realm = createRealm({budget: new Budget({maxSteps: 1})});
  try {
    await expect(realm.evaluate("globalThis.answer = /a/.source;")).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    snapshot.realm.classicScripts = true;
    const setup = vi.fn(() => ({}));
    const restored = createRealm({snapshot, extensions: [defineExtension({manifest: {version: 1, name: "probe"}, setup})]});
    try {await expect(restored.evaluate("42;")).rejects.toThrow();}
    finally {await restored.close();}
    expect(setup).not.toHaveBeenCalled();
  } finally {await realm.close();}
});


it("restores the clock before executing prepared source", async () => {
  let next = 100;
  const clock = {now: () => next++, snapshot: () => ({next}), restore: (saved: {next: number}) => {next = saved.next;}};
  const realm = createRealm({classicScripts: true, clock, budget: new Budget({maxSteps: 1})});
  try {
    await expect(realm.evaluate("globalThis.answer = Date.now();")).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    next = 900;
    const restored = createRealm({snapshot, clock});
    try {expect(await restored.evaluate("answer;")).toMatchObject({ok: true, returnValue: 100});}
    finally {await restored.close();}
  } finally {await realm.close();}
});

it("uses the same compiler continuation for extension-backed run", async () => {
  const setup = vi.fn(() => ({}));
  const extensions = [defineExtension({manifest: {version: 1, name: "probe"}, setup})];
  const source = "return /ab/.source;";
  const task = run(source, {extensions, budget: new Budget({maxSteps: 1})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(setup).not.toHaveBeenCalled();
  expect(await run(source, {snapshot, extensions})).toMatchObject({ok: true, returnValue: "ab"});
  expect(setup).toHaveBeenCalledOnce();
});
