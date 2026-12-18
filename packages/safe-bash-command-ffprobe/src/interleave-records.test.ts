import { describe, expect, it, vi } from "vitest";
import type { MediaProbeFrame, MediaProbePacket } from "@poe-code/mp4-ast";
import { interleaveProbeRecords } from "./interleave-records.js";

const packet: MediaProbePacket = {
  codec_type: "video", stream_index: 0, pts: 0, pts_time: "0", dts: 0, dts_time: "0",
  size: "1", pos: "0", flags: "K_"
};
const frame: MediaProbeFrame = { media_type: "video", stream_index: 0, pts: 1, pts_time: "1", pkt_dts: 1 };

function rows<T>(values: T[], asynchronous: boolean) {
  let index = 0;
  const next = vi.fn((): IteratorResult<T> => index < values.length
    ? { done: false, value: values[index++]! } : { done: true, value: undefined });
  const close = vi.fn((): IteratorResult<T> => ({ done: true, value: undefined }));
  const source = asynchronous
    ? { [Symbol.asyncIterator]: () => ({ next: async () => next(), return: async () => close() }) }
    : { [Symbol.iterator]: () => ({ next, return: close }) };
  return { source, next, close };
}

for (const asynchronous of [false, true]) describe(asynchronous ? "async interleave" : "sync interleave", () => {
  function setup() {
    const packets = rows([packet, { ...packet, dts: 1 }, { ...packet, dts: 2 }], asynchronous);
    const flushed = { ...frame }; delete flushed.pkt_dts;
    const frames = rows([frame, { ...frame, pkt_dts: 2 }, flushed], asynchronous);
    const records = interleaveProbeRecords(packets.source, frames.source);
    return { packets, frames, iterator: asynchronous ? records[Symbol.asyncIterator]() : records[Symbol.iterator]() };
  }

  for (const source of ["packets", "frames"] as const) {
    it.each([
      new Error("next failure"),
      AbortSignal.abort(new Error("cancelled probe")).reason,
      new RangeError("CPU budget exceeded"),
      undefined
    ])(`preserves ${source} failure identity when both closes fail: %s`, async failure => {
      const state = setup();
      expect((await state.iterator.next()).value).toEqual({ type: "packet", record: packet });
      state[source].next.mockImplementationOnce(() => { throw failure; });
      state.packets.close.mockImplementation(() => { throw new Error("packet close failure"); });
      state.frames.close.mockImplementation(() => { throw new Error("frame close failure"); });
      await expect(async () => state.iterator.next()).rejects.toBe(failure);
      expect(state.packets.close).toHaveBeenCalledTimes(1);
      expect(state.frames.close).toHaveBeenCalledTimes(1);
      expect(state.packets.next).toHaveBeenCalledTimes(source === "packets" ? 2 : 1);
      expect(state.frames.next).toHaveBeenCalledTimes(1);
      expect((await state.iterator.next()).done).toBe(true);
      await state.iterator.return();
      expect(state.packets.close).toHaveBeenCalledTimes(1);
      expect(state.frames.close).toHaveBeenCalledTimes(1);
    });
  }

  it.each(["packets", "frames"] as const)("reports %s cleanup failure on early return and closes both sources", async source => {
    const state = setup(), failure = new Error(`${source} close failure`);
    await state.iterator.next();
    state[source].close.mockImplementation(() => { throw failure; });
    await expect(async () => state.iterator.return()).rejects.toBe(failure);
    expect(state.packets.next).toHaveBeenCalledTimes(1);
    expect(state.frames.next).not.toHaveBeenCalled();
    expect(state.packets.close).toHaveBeenCalledTimes(1);
    expect(state.frames.close).toHaveBeenCalledTimes(1);
  });

  it("reports the first cleanup failure when both sources fail on early return", async () => {
    const state = setup(), failure = new Error("packet close failure");
    await state.iterator.next();
    state.packets.close.mockImplementation(() => { throw failure; });
    state.frames.close.mockImplementation(() => { throw new Error("frame close failure"); });
    await expect(async () => state.iterator.return()).rejects.toBe(failure);
    expect(state.packets.close).toHaveBeenCalledTimes(1);
    expect(state.frames.close).toHaveBeenCalledTimes(1);
    expect(state.frames.next).not.toHaveBeenCalled();
  });

  it("preserves a thrown cancellation while closing both sources", async () => {
    const state = setup(), failure = AbortSignal.abort().reason;
    await state.iterator.next();
    state.packets.close.mockImplementation(() => { throw new Error("packet close failure"); });
    state.frames.close.mockImplementation(() => { throw new Error("frame close failure"); });
    await expect(async () => state.iterator.throw(failure)).rejects.toBe(failure);
    expect(state.packets.close).toHaveBeenCalledTimes(1);
    expect(state.frames.close).toHaveBeenCalledTimes(1);
    expect(state.frames.next).not.toHaveBeenCalled();
  });

  it("interleaves lazily with one frame of lookahead and drains flush frames", async () => {
    const { packets, frames, iterator } = setup();
    expect(packets.next).not.toHaveBeenCalled();
    expect(frames.next).not.toHaveBeenCalled();
    expect((await iterator.next()).value).toEqual({ type: "packet", record: packet });
    expect(frames.next).not.toHaveBeenCalled();
    expect((await iterator.next()).value).toEqual({ type: "packet", record: { ...packet, dts: 1 } });
    expect(frames.next).toHaveBeenCalledTimes(1);
    expect((await iterator.next()).value).toEqual({ type: "frame", record: frame });
    expect(frames.next).toHaveBeenCalledTimes(1);
    expect((await iterator.next()).value).toEqual({ type: "packet", record: { ...packet, dts: 2 } });
    expect(frames.next).toHaveBeenCalledTimes(2);
    expect((await iterator.next()).value).toEqual({ type: "frame", record: { ...frame, pkt_dts: 2 } });
    expect((await iterator.next()).value).toEqual({ type: "frame", record: { ...frame, pkt_dts: undefined } });
    expect((await iterator.next()).done).toBe(true);
    await iterator.return();
    expect(packets.next).toHaveBeenCalledTimes(4);
    expect(frames.next).toHaveBeenCalledTimes(4);
    expect(packets.close).not.toHaveBeenCalled();
    expect(frames.close).not.toHaveBeenCalled();
  });
});

it("supports synchronous sources through the async iterator", async () => {
  const packets = rows([packet], false), frames = rows([frame], false);
  const records = [];
  for await (const record of interleaveProbeRecords(packets.source, frames.source)) records.push(record);
  expect(records).toEqual([{ type: "packet", record: packet }, { type: "frame", record: frame }]);
  expect(packets.close).not.toHaveBeenCalled();
  expect(frames.close).not.toHaveBeenCalled();
});
