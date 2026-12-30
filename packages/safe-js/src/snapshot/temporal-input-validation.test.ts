import {expect, it} from "vitest";
import {declareHostOperation, dump, run, type RunSnapshot} from "../index.js";
import {restore} from "../restore.js";
import {SnapshotValidationError} from "./validation.js";

it.each(["PlainDate", "PlainDateTime", "PlainMonthDay", "PlainYearMonth", "ZonedDateTime"])(
  "validates saved %s input progress before resuming", async name => {
    const source = `return Temporal.${name}.from({year:2000,month:1,day:1,timeZone:"UTC"},
      {get overflow(){mark();return "constrain"}}).monthCode;`;
    const entered = Promise.withResolvers<void>();
    const bindings = {mark: declareHostOperation(() => entered.resolve(), "re-issue")};
    const task = run(source, {bindings});
    await entered.promise;
    let snapshot: RunSnapshot;
    try { await task.pause(); snapshot = JSON.parse(await dump(task)); }
    finally { task.resume(); expect(await task).toMatchObject({ok:true, returnValue:"M01"}); }
    for (const change of ["phase", "index", "cursor", "normalized", "field phase", "field cursor", "option", "result",
      "missing options", "unfinished options", "completed numeric field", "text option", "calendar cursor", "non-calling phase",
      ...(name === "PlainYearMonth" ? ["year-month day", "year-month index"] : []), ...(name === "PlainDate" ? ["optional time slot"] : [])]) {
      const invalid = structuredClone(snapshot);
      const heap = invalid.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.${name}.from`)!;
      const state = heap[frame.state.id].entries;
      if (change === "phase") state.phase = "skip-input";
      if (change === "index") state.index = 100;
      if (change === "cursor") state.cursor = -1;
      if (change === "normalized") heap[state.normalized.id].entries.month = "bad";
      if (change === "field phase") heap[state.field.id].entries.phase = "skip-getter";
      if (change === "field cursor") heap[state.field.id].entries.cursor = -1;
      if (change === "option") heap[state.settings.id].entries.overflow = "bad";
      if (change === "result") state.result = "already-computed";
      if (change === "missing options" || change === "unfinished options") {
        state.phase="compute";delete state.field;
        if(change === "missing options") delete state.settings;
        else heap[state.settings.id].entries={};
      }
      if (change === "completed numeric field") {
        state.phase="fields";state.index=0;delete state.settings;
        Object.assign(heap[state.field.id].entries,{phase:"done",current:"bad"});
        delete heap[state.field.id].entries.property;
      }
      if (change === "text option") Object.assign(heap[state.field.id].entries,{phase:"text",current:"constrain"});
      if (change === "calendar cursor") {
        state.phase="calendar";delete state.field;delete state.settings;
        const id=Math.max(...Object.keys(heap).map(Number))+1;
        heap[id]={kind:"object",entries:{phase:"identifier",cursor:999999,current:"gregory"}};state.calendar={kind:"ref",id};
      }
      if (change === "non-calling phase") {state.phase="input";delete state.field;delete state.settings;}
      if (change === "year-month day") heap[state.normalized.id].entries.day=15;
      if (change === "year-month index") {state.phase="fields";state.index=4;delete state.settings;}
      if (change === "optional time slot") {
        const id=Math.max(...Object.keys(heap).map(Number))+1;
        heap[id]={kind:"object",entries:{isoYear:2000,isoMonth:1,isoDay:1,calendar:"iso8601",hour:"bad"}};state.fields={kind:"ref",id};
      }
      expect(() => restore(invalid, {source, bindings}), change).toThrow(SnapshotValidationError);
    }
  }
);
