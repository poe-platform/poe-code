import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

const methods = [
  {name: "timeZoneId", suffix: "", expected: "UTC"},
  {name: "instant", suffix: ".epochNanoseconds", expected: 7000000n},
  {name: "plainDateTimeISO", suffix: ".hour", expected: 0},
  {name: "zonedDateTimeISO", suffix: ".epochNanoseconds", expected: 7000000n},
  {name: "plainDateISO", suffix: ".day", expected: 1},
  {name: "plainTimeISO", suffix: ".hour", expected: 0}
];

it.each(methods)("preserves Temporal.Now.$name through one-step checkpoints", async ({name, suffix, expected}) => {
  const Native = Intl.DateTimeFormat;
  const zone = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function () {return new Native("en", {timeZone: "UTC"});});
  const now = vi.fn(() => 7), effect = vi.fn(), clock = {now, snapshot: () => undefined};
  const source = `effect();return Temporal.Now.${name}()${suffix};`;
  let snapshot: RunSnapshot | undefined, result;
  try {
    for (let slice = 0; slice < 60; slice++) {
      const task = run(source, {snapshot, clock, bindings: {effect}, budget: new Budget({maxSteps: 1})});
      try {result = await task; break;} catch (error) {expect(error).toMatchObject({budget: "steps"});}
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
    }
    expect(result).toMatchObject({ok: true, returnValue: expected});
    expect(effect).toHaveBeenCalledOnce();
    expect(now).toHaveBeenCalledTimes(name === "timeZoneId" ? 0 : 1);
    expect(zone).toHaveBeenCalledTimes(name === "instant" ? 0 : 1);
  } finally {zone.mockRestore();}
});

it.each(["plainDateTimeISO", "zonedDateTimeISO", "plainDateISO", "plainTimeISO"])(
  "retains explicit Temporal.Now.%s zone preparation across bounded slices", async name => {
    const now = vi.fn(() => 7), effect = vi.fn(), clock = {now, snapshot: () => undefined};
    const source = `effect();let args=0;return [Temporal.Now.${name}((args++,'+05:30')).${name === "plainDateISO" ? "day" : "hour"},args];`;
    let snapshot: RunSnapshot | undefined, result;
    for (let slice = 0; slice < 80; slice++) {
      const task = run(source, {snapshot, clock, bindings: {effect}, budget: new Budget({maxSteps: 1})});
      try {result = await task; break;} catch (error) {expect(error).toMatchObject({budget: "steps"});}
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
    }
    expect(result).toMatchObject({ok: true, returnValue: [name === "plainDateISO" ? 1 : 5, 1]});
    expect(effect).toHaveBeenCalledOnce();
    expect(now).toHaveBeenCalledOnce();
  }
);

it.each(methods.filter(method => method.name !== "timeZoneId"))(
  "independently restores the sampled Temporal.Now.$name result", async ({name, suffix, expected}) => {
    const Native = Intl.DateTimeFormat;
    const zone = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function () {return new Native("en", {timeZone: "UTC"});});
    let budget = new Budget({dataSize: 1000000}), before = 0;
    const now = vi.fn(() => {before = budget.peakDataSize; return 7;}), effect = vi.fn(), clock = {now, snapshot: () => undefined};
    const source = `effect();const value=Temporal.Now.${name}();return [value${suffix},Object.getPrototypeOf(value)===Temporal.${name === "instant" ? "Instant" : name === "zonedDateTimeISO" ? "ZonedDateTime" : name === "plainDateTimeISO" ? "PlainDateTime" : name === "plainDateISO" ? "PlainDate" : "PlainTime"}.prototype];`;
    try {
      expect(await run(source, {clock, budget, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, true]});
      budget = new Budget({dataSize: before});
      now.mockClear(); effect.mockClear(); zone.mockClear();
      const task = run(source, {clock, budget, bindings: {effect}});
      await expect(task).rejects.toMatchObject({budget: "dataSize"});
      expect(now).toHaveBeenCalledOnce();
      const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
      const heap = snapshot.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.Now.${name}`);
      expect(heap[frame.state.id].entries.phase).toBe("install");
      now.mockImplementation(() => {throw new Error("Repeated clock read");});
      zone.mockImplementation(() => {throw new Error("Repeated default-zone read");});
      for (let fork = 0; fork < 2; fork++)
        expect(await run(source, {snapshot: structuredClone(snapshot), clock, bindings: {effect}}))
          .toMatchObject({ok: true, returnValue: [expected, true]});
      for (const field of ["result", "phase", "index"]) {
        const invalid = structuredClone(snapshot), progress = (invalid.heap as Record<string, any>)[frame.state.id].entries;
        progress[field] = field === "phase" ? "unknown" : 1;
        await expect(run(source, {snapshot: invalid, clock, bindings: {effect}})).rejects.toMatchObject({name: "SnapshotValidationError"});
      }
      expect(now).toHaveBeenCalledOnce();
      expect(effect).toHaveBeenCalledOnce();
    } finally {zone.mockRestore();}
  }
);

it.each(["plainDateTimeISO", "zonedDateTimeISO", "plainDateISO", "plainTimeISO"])(
  "retains Temporal.Now.%s parsed zone across repeated admission failures", async name => {
    const now = vi.fn(() => 7), effect = vi.fn(), clock = {now, snapshot: () => undefined};
    const source = `effect();const zone='+01';let reads=0;await 0;
      return [Temporal.Now.${name}((reads++,zone)).${name === "plainDateISO" ? "day" : "hour"},reads];`;
    const initial = run(source, {clock, bindings: {effect}});
    let snapshot: RunSnapshot = JSON.parse(await dump(initial));
    const expected = await initial;
    expect(expected).toMatchObject({ok: true, returnValue: [1, 1]});
    for (let cycle = 0; cycle < 3; cycle++) {
      const task = run(source, {snapshot, clock, bindings: {effect}, budget: new Budget({stringLength: 3})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
    }
    expect(now).toHaveBeenCalledOnce();
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), clock, bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: expected.returnValue});
    expect(now).toHaveBeenCalledTimes(3);
    expect(effect).toHaveBeenCalledOnce();
  }
);
