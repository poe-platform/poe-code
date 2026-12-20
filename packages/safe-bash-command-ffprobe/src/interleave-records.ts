import type { ProbePacket as MediaProbePacket, ProbeFrame as MediaProbeFrame } from "./probe-types.js";

type Rows<T> = Iterable<T> | AsyncIterable<T>;

// Frame DTS identifies the packet that releases a decoded frame. Frames without
// DTS are decoder flush output and follow the final packet. Audio skip samples
// can advance frame DTS within its packet; its byte position still identifies it.
function released(frame: MediaProbeFrame, packet: MediaProbePacket): boolean {
  return frame.stream_index === packet.stream_index && frame.pkt_dts !== undefined && (packet.dts !== undefined && frame.pkt_dts <= packet.dts
    || frame.media_type === "audio" && Number(frame.pkt_pos) >= 0 && frame.pkt_pos === packet.pos);
}

export function interleaveProbeRecords(packets: Rows<MediaProbePacket>, frames: Rows<MediaProbeFrame>) {
  return {
    *[Symbol.iterator]() {
      const iterator = (frames as Iterable<MediaProbeFrame>)[Symbol.iterator]();
      let packetIterator: Iterator<MediaProbePacket> | undefined;
      let next: IteratorResult<MediaProbeFrame> | undefined;
      let packetsDone = false, failed = false, failure: unknown;
      try {
        packetIterator = (packets as Iterable<MediaProbePacket>)[Symbol.iterator]();
        for (;;) {
          const item = packetIterator.next();
          if (item.done) { packetsDone = true; break; }
          const packet = item.value;
          yield { type: "packet", record: packet };
          next ??= iterator.next();
          while (!next.done && released(next.value, packet)) {
            yield { type: "frame", record: next.value };
            next = iterator.next();
          }
        }
        next ??= iterator.next();
        while (!next.done) {
          yield { type: "frame", record: next.value };
          next = iterator.next();
        }
      } catch (error) { failed = true; failure = error; }
      finally {
        // Retire both sources without replacing an earlier read/cancellation error.
        for (const pending of [packetsDone ? undefined : packetIterator, next?.done ? undefined : iterator]) {
          try { pending?.return?.(); }
          catch (error) { if (!failed) { failed = true; failure = error; } }
        }
        // Cleanup errors must also reach callers that return early; the first failure wins.
        // eslint-disable-next-line no-unsafe-finally
        if (failed) throw failure;
      }
    },
    async *[Symbol.asyncIterator]() {
      const iterator = Symbol.asyncIterator in frames ? frames[Symbol.asyncIterator]() : frames[Symbol.iterator]();
      let packetIterator: Iterator<MediaProbePacket> | AsyncIterator<MediaProbePacket> | undefined;
      let next: IteratorResult<MediaProbeFrame> | undefined;
      let packetsDone = false, failed = false, failure: unknown;
      try {
        packetIterator = Symbol.asyncIterator in packets ? packets[Symbol.asyncIterator]() : packets[Symbol.iterator]();
        for (;;) {
          const item = await packetIterator.next();
          if (item.done) { packetsDone = true; break; }
          const packet = item.value;
          yield { type: "packet", record: packet };
          next ??= await iterator.next();
          while (!next.done && released(next.value, packet)) {
            yield { type: "frame", record: next.value };
            next = await iterator.next();
          }
        }
        next ??= await iterator.next();
        while (!next.done) {
          yield { type: "frame", record: next.value };
          next = await iterator.next();
        }
      } catch (error) { failed = true; failure = error; }
      finally {
        // Retire both sources without replacing an earlier read/cancellation error.
        for (const pending of [packetsDone ? undefined : packetIterator, next?.done ? undefined : iterator]) {
          try { await pending?.return?.(); }
          catch (error) { if (!failed) { failed = true; failure = error; } }
        }
        // Cleanup errors must also reach callers that return early; the first failure wins.
        // eslint-disable-next-line no-unsafe-finally
        if (failed) throw failure;
      }
    },
  };
}
