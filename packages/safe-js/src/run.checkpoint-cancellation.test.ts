import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  "try{mark();await wait()}catch(error){events.push(error.message)}finally{events.push('finally')}return events",
  "function work(){try{mark();return 7}catch(error){events.push(error.message)}finally{events.push('finally')}}work();return events",
])("delivers cancellation into live and restored checkpointed code: %s", async body => {
  const source = `const events=[];${body}`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const bindings = {mark: declareHostOperation(() => reached(), "re-issue"), wait: declareHostOperation(() => new Promise(() => {}), "re-issue")};
  const controller = new AbortController();
  const original = run(source, {bindings, signal: controller.signal});
  const outcome = original.then(({ok, returnValue}) => ({ok, returnValue}), error => ({rejected: String(error)}));
  await ready;
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    controller.abort(new Error("stop"));
    original.resume();
  }
  const restoredController = new AbortController();
  restoredController.abort(new Error("stop"));
  const restored = await run(source, {snapshot, bindings, signal: restoredController.signal})
    .then(({ok, returnValue}) => ({ok, returnValue}), error => ({rejected: String(error)}));
  expect(await outcome).toEqual({ok: true, returnValue: ["stop", "finally"]});
  expect(restored).toEqual({ok: true, returnValue: ["stop", "finally"]});
});

it.each([
  "function* work(){try{mark();yield 7}catch(error){events.push(error.message)}finally{events.push('finally')}}for(const value of work()){}return events",
  "class Work{static{try{mark();0}catch(error){events.push(error.message)}finally{events.push('finally')}}}return events",
])("delivers cancellation into a paused iterator or initializer: %s", async body => {
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const controller = new AbortController();
  const active = run(`const events=[];${body}`, {signal: controller.signal, bindings: {
    mark: declareHostOperation(() => reached(), "re-issue")
  }});
  const outcome = active.then(({ok, returnValue}) => ({ok, returnValue}), error => ({rejected: String(error)}));
  await ready;
  await active.pause();
  controller.abort(new Error("stop"));
  active.resume();
  expect(await outcome).toEqual({ok: true, returnValue: ["stop", "finally"]});
});
