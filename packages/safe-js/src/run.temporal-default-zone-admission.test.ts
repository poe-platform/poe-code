import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

const methods = [
  {name: "timeZoneId", suffix: ""},
  {name: "plainDateTimeISO", suffix: ".hour"},
  {name: "zonedDateTimeISO", suffix: ".epochNanoseconds"},
  {name: "plainDateISO", suffix: ".day"},
  {name: "plainTimeISO", suffix: ".hour"}
];

it.each(methods.flatMap(method => ["run", "extension", "module", "realm", "classic"].flatMap(mode =>
  ["dataSize", "stringLength"].map(budgetName => ({...method, mode, budgetName})))))(
  "retains the sampled Temporal.Now.$name zone across $budgetName admission in $mode",
  async ({name, suffix, mode, budgetName}) => {
    const Native = Intl.DateTimeFormat;
    const timeZone = new Native("en", {timeZone: "America/Argentina/Rio_Gallegos"}).resolvedOptions().timeZone;
    let budget = new Budget({dataSize: 1000000}), before = 0;
    const zone = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function () {
      before = budget.peakDataSize;
      return new Native("en", {timeZone});
    });
    const now = vi.fn(() => 7), effect = vi.fn(), clock = {now, snapshot: () => undefined};
    const options = mode === "extension" ? {extensions: []}
      : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const persistent = mode === "realm" || mode === "classic";
    const preparedClassic = mode === "classic" && budgetName === "stringLength";
    const read = mode === "classic" ? `answer${preparedClassic ? suffix : ""};` : "return answer;";
    const source = preparedClassic ? "effect();answer=f();" : `${mode === "module" && budgetName === "stringLength" ? "await 0;" : ""}effect();globalThis.answer=Temporal.Now.${name}()${suffix};
      ${mode === "module" ? "export const result=answer;" : mode === "classic" ? "answer;" : "return answer;"}`;
    let realm = persistent ? createRealm({classicScripts: mode === "classic", budget, clock, bindings: {effect}}) : undefined;
    try {
      let prepared;
      if (preparedClassic) {
        expect(await realm!.evaluate(`var f=Temporal.Now.${name},answer;`)).toMatchObject({ok: true});
        prepared = JSON.parse(await dump(realm!));
      }
      const initial = realm?.evaluate(source) ?? run(source, {...options, budget, clock, bindings: {effect}});
      if (mode === "module" && budgetName === "stringLength") prepared = JSON.parse(await dump(initial));
      const baseline = await initial;
      expect(baseline).toMatchObject({ok: true});
      const expected = preparedClassic ? (await realm!.evaluate(read)).returnValue
        : mode === "module" ? baseline.returnValue.result : baseline.returnValue;
      await realm?.close();
      budget = new Budget({[budgetName]: budgetName === "dataSize" ? before : timeZone.length - 1});
      zone.mockClear(); now.mockClear(); effect.mockClear();
      realm = persistent ? createRealm({classicScripts: mode === "classic", snapshot: prepared, budget, clock, bindings: {effect}}) : undefined;
      const task = realm?.evaluate(source) ?? run(source, {...options, snapshot: prepared, budget, clock, bindings: {effect}});
      await expect(task).rejects.toMatchObject({budget: budgetName});
      expect(zone).toHaveBeenCalledOnce();
      expect(now).not.toHaveBeenCalled();
      expect(effect).toHaveBeenCalledOnce();
      const snapshot = JSON.parse(await dump(realm ?? task, {onFailure: "checkpoint"}));
      expect(snapshot.execution ?? snapshot.moduleGraph).toBeDefined();
      await realm?.close();
      zone.mockImplementation(function () {throw new Error("Repeated default-zone read");});
      effect.mockImplementation(() => {throw new Error("Repeated completed prefix");});
      for (let fork = 0; fork < 2; fork++) {
        realm = persistent ? createRealm({snapshot: structuredClone(snapshot), clock, bindings: {effect}}) : undefined;
        const result = await (realm?.evaluate(read)
          ?? run(source, {...options, snapshot: structuredClone(snapshot), clock, bindings: {effect}}));
        expect(result).toMatchObject({ok: true});
        expect(mode === "module" ? result.returnValue.result : result.returnValue).toEqual(expected);
        await realm?.close();
      }
      expect(zone).toHaveBeenCalledOnce();
      expect(effect).toHaveBeenCalledOnce();
      expect(now).toHaveBeenCalledTimes(name === "timeZoneId" ? 0 : 2);
    } finally {zone.mockRestore(); await realm?.close();}
  }
);

it.each(["timeZoneId", "plainDateISO"])("keeps the pending %s zone through repeated string admission failures", async name => {
  const Native = Intl.DateTimeFormat;
  const zone = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function () {return new Native("en", {timeZone: "UTC"});});
  const effect = vi.fn(), now = vi.fn(() => 7), clock = {now, snapshot: () => undefined};
  const source = `effect();return Temporal.Now.${name}()${name === "timeZoneId" ? "" : ".day"};`;
  let snapshot;
  try {
    for (let cycle = 0; cycle < 3; cycle++) {
      const task = run(source, {snapshot, clock, bindings: {effect}, budget: new Budget({stringLength: 2})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
      expect(zone).toHaveBeenCalledOnce();
      expect(effect).toHaveBeenCalledOnce();
      expect(now).not.toHaveBeenCalled();
      zone.mockImplementation(function () {throw new Error("Repeated default-zone read");});
      effect.mockImplementation(() => {throw new Error("Repeated completed prefix");});
    }
    expect(await run(source, {snapshot, clock, bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: name === "timeZoneId" ? "UTC" : 1});
    if (name === "timeZoneId") {
      const heap = snapshot.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Temporal.Now.timeZoneId");
      expect(frame.call).toBeDefined();
      for (const [field, value] of [["phase", "admit"], ["index", 1], ["zone", 7]]) {
        const invalid = structuredClone(snapshot);
        invalid.heap[frame.state.id].entries[field] = value;
        await expect(run(source, {snapshot: invalid, clock, bindings: {effect}})).rejects.toMatchObject({name: "SnapshotValidationError"});
      }
    }
    expect(now).toHaveBeenCalledTimes(name === "timeZoneId" ? 0 : 1);
  } finally {zone.mockRestore();}
});
