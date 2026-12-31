import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {localeMember} from "./interp/intl-locale.js";

vi.mock("./interp/intl-locale.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-locale.js")>();
  return {...original, localeMember: vi.fn(original.localeMember)};
});

const members = [
  {member: "toString", tag: "en-Latn-GB", expected: "en-Latn-GB", limit: 2},
  {member: "baseName", tag: "en-Latn-GB", expected: "en-Latn-GB", limit: 2},
  {member: "language", tag: "en", expected: "en", limit: 1},
  {member: "script", tag: "en-Latn", expected: "Latn", limit: 2},
  {member: "region", tag: "en-GB", expected: "GB", limit: 1},
  {member: "variants", tag: "en-fonipa", expected: "fonipa", limit: 2},
  {member: "calendar", tag: "en-u-ca-gregory", expected: "gregory", limit: 2},
  {member: "collation", tag: "en-u-co-phonebk", expected: "phonebk", limit: 2},
  {member: "firstDayOfWeek", tag: "en-u-fw-mon", expected: "mon", limit: 2},
  {member: "hourCycle", tag: "en-u-hc-h23", expected: "h23", limit: 2},
  {member: "caseFirst", tag: "en-u-kf-upper", expected: "upper", limit: 2},
  {member: "numberingSystem", tag: "en-u-nu-latn", expected: "latn", limit: 2}
];

it.each(members)("retains Locale.$member output across repeated admission failures", async ({member, tag, expected, limit}) => {
  const query = vi.mocked(localeMember), effect = vi.fn();
  const source = `effect();let reads=0;const locale=new Intl.Locale('${tag}');const target={get value(){reads++;return locale}};
    await 0;return [target.value.${member}${member === "toString" ? "()" : ""},reads];`;
  try {
    query.mockReset();
    const initial = run(source, {bindings: {effect}});
    let snapshot = JSON.parse(await dump(initial));
    expect(await initial).toMatchObject({ok: true, returnValue: [expected, 1]});
    query.mockClear();
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: limit})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(query).toHaveBeenCalledTimes(member === "toString" ? 0 : 1);
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    query.mockImplementation(() => {throw new Error("Repeated Locale member lookup");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: limit})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, 1]});
    expect(query).toHaveBeenCalledTimes(member === "toString" ? 0 : 1);
    expect(effect).toHaveBeenCalledOnce();
  } finally {query.mockReset();}
});


it.each(members.flatMap(member => ["result", "missing", "phase"].map(field => ({...member, field}))))(
  "rejects invalid Locale.$member output $field", async ({member, tag, limit, field}) => {
    const source = `const locale=new Intl.Locale('${tag}');await 0;return locale.${member}${member === "toString" ? "()" : ""};`;
    const initial = run(source), before = JSON.parse(await dump(initial));
    await initial;
    const task = run(source, {snapshot: before, budget: new Budget({stringLength: limit})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.Locale.${member}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "missing") delete state.result;
    else frame.phase = "read";
    await expect(run(source, {snapshot})).rejects.toMatchObject({name: "SnapshotValidationError"});
  }
);

it.each(["direct", "indirect", "reflect"])("retains a Locale getter result inside String conversion (%s)", async kind => {
  const query = vi.mocked(localeMember), effect = vi.fn();
  const expression = kind === "direct" ? "locale.calendar" : kind === "indirect"
    ? "getter.call(locale,args++)"
    : "Reflect.get(Intl.Locale.prototype,key,locale)";
  const source = `effect();const locale=new Intl.Locale('en-u-ca-gregory');const key='calendar';
    const getter=Object.getOwnPropertyDescriptor(Intl.Locale.prototype,key).get;let calls=0,args=0;await 0;
    return String({toString(){calls++;return ${expression}}})+calls+args;`;
  try {
    query.mockClear();
    const initial = run(source, {bindings: {effect}}), before = JSON.parse(await dump(initial));
    await initial;
    query.mockClear();
    const task = run(source, {snapshot: before, bindings: {effect}, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    query.mockImplementation(() => {throw new Error("Repeated Locale member lookup");});
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: `gregory1${kind === "indirect" ? 1 : 0}`});
    expect(query).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {query.mockReset();}
});
