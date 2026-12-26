import {expect, it, vi} from "vitest";
import {run, type RunSnapshot} from "./run.js";
import {dump, serializeSafeJSSnapshot} from "./dump.js";
import {restore} from "./restore.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it("saves a synchronous module frame without repeating its completed loop", async () => {
  const source = 'import {mark} from "host"; let total=0; for(let i=0;i<200;i++)total+=i; mark(); export const result=total+7;';
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {sourceType: "module", modules: {host: {mark: declareHostOperation(entered, "re-issue")}}});
  await ready;
  await original.pause();
  let checkpoint: string;
  try {checkpoint = await dump(original);}
  finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: {result: 19907}});}
  const repeated = vi.fn(() => {throw new Error("Completed module prefix ran again");});
  const resumed = await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}),
    modules: {host: {mark: declareHostOperation(repeated, "re-issue")}}});
  expect(resumed).toMatchObject({ok: true, returnValue: {result: 19907}});
  expect(resumed.stats.nodeVisits).toBeLessThan(50);
  expect(repeated).not.toHaveBeenCalled();
});

it.each([false, true].flatMap(cycle => [false, true].map(tla => ({cycle, tla}))))(
  "resumes a dependency cursor and cycle stack (cycle=$cycle, tla=$tla)", async ({cycle, tla}) => {
    const source = `import "before"; import {value} from "leaf"; import "after";
      import {record} from "host"; export function read() {return 2;}
      record("entry"); export const result = value;`;
    const sources: Record<string, string> = {
      before: 'import {record} from "host"; record("before");',
      leaf: `${cycle ? 'import {read} from "entry";' : ''}
        import {mark, record, wait} from "host";
        let total=0; for(let i=0;i<200;i++)total+=i; mark();
        ${tla ? 'await wait();' : ''}
        record("leaf-tail"); export const value=total+${cycle ? 'read()' : '2'};`,
      after: 'import {record} from "host"; record("after");'
    };
    const resolver = vi.fn((id: string) => ({id, source: id === "entry" ? source : sources[id]!}));
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {entered=resolve;});
    const originalRecord = vi.fn();
    const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: resolver,
      modules: {host: {mark: declareHostOperation(entered, "re-issue"), record: originalRecord,
        wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}});
    let checkpoint: string;
    try {await ready; await original.pause(); checkpoint=await dump(original);}
    finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: {result: 19902}});}
    for (let round=0;round<2;round++) {
      const record = vi.fn();
      const mark = vi.fn(() => {throw new Error("Module prefix repeated");});
      let after!: () => void;
      const afterReady = new Promise<void>(resolve => {after=resolve;});
      let finish!: () => void;
      const waiting = new Promise<void>(resolve => {finish=resolve;});
      const restored = run(source, {snapshot: restore(JSON.parse(checkpoint), {source}),
        modules: {host: {mark: declareHostOperation(mark, "re-issue"),
          record: (event: string) => {record(event); if (event === "after") after();},
          wait: declareHostOperation(() => waiting, "re-issue")}}});
      let awaitedCheckpoint: string | undefined;
      try {
        if (tla) {
          await afterReady;
          expect(record.mock.calls).toEqual([["after"]]);
          awaitedCheckpoint=await dump(restored);
        }
      } finally {finish();}
      const result = await restored;
      expect(result).toMatchObject({ok: true, returnValue: {result: 19902}});
      expect(result.stats.nodeVisits).toBeLessThan(100);
      expect(mark).not.toHaveBeenCalled();
      expect(record.mock.calls).toEqual(tla ? [["after"], ["leaf-tail"], ["entry"]] : [["leaf-tail"], ["after"], ["entry"]]);
      if (awaitedCheckpoint !== undefined) {
        const tail = vi.fn();
        expect(await run(source, {snapshot: restore(JSON.parse(awaitedCheckpoint), {source}),
          modules: {host: {mark: declareHostOperation(mark, "re-issue"), record: tail,
            wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
          .toMatchObject({ok: true, returnValue: {result: 19902}});
        expect(tail.mock.calls).toEqual([["leaf-tail"], ["entry"]]);
      }
    }
  }, 3000
);

it.each([false, true])("resumes scheduled module checkpoints (dynamic=%s)", async dynamic => {
  const source = dynamic
    ? 'const leaf=await import("leaf"); let n=leaf.value; n++; export const result=n;'
    : 'import {value} from "leaf"; let n=value; n++; export const result=n;';
  const leaf = 'let value=0; value++; value++; export {value};';
  const checkpoints: RunSnapshot[] = [];
  let time=0;
  const now=vi.spyOn(Date, "now").mockImplementation(() => ++time);
  try {
    expect(await run(source, {sourceType: "module", filename: "entry", sourceResolver: id => ({id, source: leaf}),
      snapshotIntervalMs: 1, snapshotBackend: {
        async read() {return undefined;},
        async write(snapshot) {checkpoints.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
        async remove() {}
      }})).toMatchObject({ok: true, returnValue: {result: 3}});
  } finally {now.mockRestore();}
  const saved = checkpoints.filter(snapshot => Object.values(snapshot.heap ?? {}).some(value =>
    (value as {executionRoot?: {checkpoint?: boolean}}).executionRoot?.checkpoint === true));
  expect(saved.length).toBeGreaterThan(2);
  for (const checkpoint of saved) {
    expect(await run(source, {snapshot: checkpoint, sourceResolver: id => ({id, source: leaf})}))
      .toMatchObject({ok: true, returnValue: {result: 3}});
  }
}, 3000);

it.each([{tla: false, width: 0}, {tla: true, width: 0}, {tla: false, width: 40}])(
  "checkpoints a restored module again before its first await (tla=$tla, extra dependencies=$width)", async ({tla, width}) => {
  const source = Array.from({length: width}, (_, i) => `import "m${i}";`).join("\n")+
    'import {value} from "leaf"; export const result=value;';
  const leaf = `import {mark, wait} from "host"; let total=0;
    for(let i=0;i<200;i++)total+=i; mark(0); mark(1);
    ${tla ? 'await wait();' : ''} export const value=total;`;
  let snapshot: ReturnType<typeof restore> | undefined;
  for (let phase=0;phase<3;phase++) {
    let ready!: () => void;
    const entered = new Promise<void>(resolve => {ready=resolve;});
    const mark = vi.fn((index: number) => {if (index===phase) ready();});
    const execution = run(source, {sourceType: "module", filename: "entry", snapshot,
      sourceResolver: id => ({id, source: id === "leaf" ? leaf : "export const value=0;"}), modules: {host: {
        mark: declareHostOperation(mark, "re-issue"), wait: declareHostOperation(() => Promise.resolve(), "re-issue")
      }}});
    try {
      if (phase<2) {
        await entered;
        await execution.pause();
        snapshot=restore(JSON.parse(await dump(execution)), {source});
      }
    } finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: {result: 19900}});}
    expect(mark.mock.calls).toEqual(phase===0 ? [[0], [1]] : phase===1 ? [[1]] : []);
  }
});
