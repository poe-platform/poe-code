import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultRuntime, yieldEventLoop } from "./runtime.js";

let tasks: (() => void)[];
let channels: TaskChannel[];

class TaskChannel {
  port1 = { onmessage: null as (() => void) | null, close: vi.fn() };
  port2 = {
    postMessage: vi.fn(() => { tasks.push(() => this.port1.onmessage?.()); }),
    close: vi.fn()
  };
  constructor() { channels.push(this); }
}

beforeEach(() => {
  tasks = [];
  channels = [];
  vi.stubGlobal("setImmediate", undefined);
  vi.stubGlobal("MessageChannel", TaskChannel);
  vi.stubGlobal("setTimeout", vi.fn((callback: () => void) => { tasks.push(callback); }));
  vi.stubGlobal("scheduler", { yield: vi.fn(() => Promise.resolve()) });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("gives each concurrent yield a task and releases the queue and ports when drained", async () => {
  const completed: number[] = [];
  const turns = [0, 1, 2].map(index => yieldEventLoop().then(() => {
    if (index === 2) {
      expect(channels[0]!.port1.onmessage).toBeNull();
      expect(channels[0]!.port1.close).toHaveBeenCalledOnce();
      expect(channels[0]!.port2.close).toHaveBeenCalledOnce();
    } else {
      expect(channels[0]!.port1.close).not.toHaveBeenCalled();
      expect(channels[0]!.port2.close).not.toHaveBeenCalled();
    }
    completed.push(index);
  }));
  await Promise.resolve();
  expect(completed).toEqual([]);
  expect(channels).toHaveLength(1);
  expect(tasks).toHaveLength(3);
  for (const index of [0, 1, 2]) {
    tasks.shift()!();
    await turns[index];
    expect(completed).toEqual([0, 1, 2].slice(0, index + 1));
  }
  expect(tasks).toHaveLength(0);
  expect(setTimeout).not.toHaveBeenCalled();
  expect(globalThis.scheduler.yield).not.toHaveBeenCalled();
});

it("does not allocate or schedule for an already cancelled signal", async () => {
  const reason = { cancelled: true };
  await expect(defaultRuntime.yieldTurn(AbortSignal.abort(reason))).rejects.toBe(reason);
  expect(channels).toHaveLength(0);
  expect(tasks).toHaveLength(0);
});

it("preserves registration order when the host selects another port's task queue first", async () => {
  const completed: number[] = [];
  const turns = [0, 1, 2].map(index => yieldEventLoop().then(() => { completed.push(index); }));
  // Independent MessagePorts have independent task queues. The host need not
  // choose those queues in the order in which their messages were posted.
  tasks.pop()!();
  await Promise.resolve();
  expect(completed).toEqual([0]);
  while (tasks.length) tasks.pop()!();
  await Promise.all(turns);
  expect(completed).toEqual([0, 1, 2]);
});

it("observes a queued cancellation task and closes both ports on rejection", async () => {
  const controller = new AbortController();
  const reason = new Error("timer cancellation");
  setTimeout(() => controller.abort(reason), 0);
  const turn = defaultRuntime.yieldTurn(controller.signal);
  const rejected = expect(turn).rejects.toBe(reason);
  expect(tasks).toHaveLength(2);
  tasks.shift()!();
  tasks.shift()!();
  await rejected;
  expect(channels[0]!.port1.onmessage).toBeNull();
  expect(channels[0]!.port1.close).toHaveBeenCalledOnce();
  expect(channels[0]!.port2.close).toHaveBeenCalledOnce();
  expect(tasks).toHaveLength(0);
});

it("does not let one cancelled caller affect another pending yield", async () => {
  const controller = new AbortController();
  const reason = { stopped: true };
  const cancelled = defaultRuntime.yieldTurn(controller.signal);
  const rejected = expect(cancelled).rejects.toBe(reason);
  const active = defaultRuntime.yieldTurn(new AbortController().signal);
  controller.abort(reason);
  tasks.shift()!();
  await rejected;
  expect(channels[0]!.port1.close).not.toHaveBeenCalled();
  tasks.shift()!();
  await active;
  expect(channels[0]!.port1.close).toHaveBeenCalledOnce();
  expect(channels[0]!.port2.close).toHaveBeenCalledOnce();
});

it("keeps task opportunities and releases ports with frozen clocks", async () => {
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  for (let index = 0; index < 16; index++) {
    let completed = false;
    const turn = yieldEventLoop().then(() => { completed = true; });
    await Promise.resolve();
    expect(completed).toBe(false);
    expect(tasks).toHaveLength(1);
    tasks.shift()!();
    await turn;
    expect(channels[index]!.port1.onmessage).toBeNull();
    expect(channels[index]!.port1.close).toHaveBeenCalledOnce();
    expect(channels[index]!.port2.close).toHaveBeenCalledOnce();
  }
});

it("preserves Node's setImmediate preference", async () => {
  const immediate = vi.fn((callback: () => void) => { tasks.push(callback); });
  vi.stubGlobal("setImmediate", immediate);
  let completed = false;
  const turn = yieldEventLoop().then(() => { completed = true; });
  await Promise.resolve();
  expect(completed).toBe(false);
  expect(immediate).toHaveBeenCalledOnce();
  expect(channels).toHaveLength(0);
  expect(setTimeout).not.toHaveBeenCalled();
  tasks.shift()!();
  await turn;
});

it("uses a cancellable timer task when neither task primitive is available", async () => {
  vi.stubGlobal("MessageChannel", undefined);
  const controller = new AbortController();
  const reason = new Error("fallback cancellation");
  setTimeout(() => controller.abort(reason), 0);
  const turn = defaultRuntime.yieldTurn(controller.signal);
  const rejected = expect(turn).rejects.toBe(reason);
  expect(setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 0);
  expect(tasks).toHaveLength(2);
  expect(channels).toHaveLength(0);
  tasks.shift()!();
  tasks.shift()!();
  await rejected;
});
