import { PagedStorage, IntegerTable } from "@poe-code/safe-fs/storage";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import type { ProbePacket as MediaProbePacket, ProbeFrame as MediaProbeFrame } from "./probe-types.js";

// Stored timestamp strings are private backing data; public JSON emits integer tokens.
function restoreStoredTicks(key: string, value: unknown): unknown {
  if (key !== "" || !value || typeof value !== "object") return value;
  const row = value as Record<string, unknown>;
  for (const field of ["pts", "dts", "pkt_dts", "best_effort_timestamp"])
    if (typeof row[field] === "string") row[field] = BigInt(row[field]);
  return row;
}

interface ReadInterval {
  start: number | undefined;
  relativeStart: boolean;
  end: number | undefined;
  relativeEnd: boolean;
  packets: boolean;
}

export function parseReadIntervals(value: string): ReadInterval[] {
  function time(text: string): number {
    const negative = text.startsWith("-");
    if (negative) text = text.slice(1);
    let scale = 1000000n, precision = 6;
    for (const [suffix, factor, digits] of [["us", 1n, 0], ["ms", 1000n, 3], ["s", 1000000n, 6]] as const) {
      if (text.endsWith(suffix)) { text = text.slice(0, -suffix.length); scale = factor; precision = digits; break; }
    }
    const [clock, fraction = "", ...extra] = text.split(".");
    const parts = clock!.split(":");
    const maxDuration = 9223372036854775807n;
    if (extra.length || parts.length > 3)
      throw new Error(`Invalid read interval time '${text}'`);
    let seconds = 0n;
    for (const [index, part] of parts.entries()) {
      const hours = parts.length === 3 && index === 0;
      if (!part || parts.length > 1 && part.length > (hours ? 4 : 2))
        throw new Error(`Invalid read interval time '${text}'`);
      let field = 0n;
      for (const digit of part) {
        if (digit < "0" || digit > "9") throw new Error(`Invalid read interval time '${text}'`);
        field = field * 10n + BigInt(digit);
        if (field > maxDuration) throw new Error(`Invalid read interval time '${text}'`);
      }
      if (parts.length > 1 && !hours && field > 59n)
        throw new Error(`Invalid read interval time '${text}'`);
      seconds = seconds * 60n + field;
    }
    for (const digit of fraction) {
      if (digit < "0" || digit > "9") throw new Error(`Invalid read interval time '${text}'`);
    }
    // Validate exact microseconds before converting to the packet API's seconds.
    const micros = seconds * scale + BigInt(fraction.slice(0, precision).padEnd(precision, "0") || "0");
    if (micros > maxDuration) throw new Error(`Invalid read interval time '${text}'`);
    return Number(negative ? -micros : micros) / 1e6;
  }
  return value.split(",").map(interval => {
    const parts = interval.split("%");
    if (!interval || parts.length > 2) throw new Error(`Invalid read interval '${interval}'`);
    const start = parts[0]!, end = parts[1] ?? "";
    const relativeStart = start.startsWith("+"), relativeEnd = end.startsWith("+");
    const packets = end.startsWith("+#");
    const count = packets ? Number(end.slice(2)) : undefined;
    if (packets && (!end.slice(2) || [...end.slice(2)].some(c => c < "0" || c > "9") || !Number.isSafeInteger(count)))
      throw new Error(`Invalid read interval packet count '${end}'`);
    return { start: start ? time(relativeStart ? start.slice(1) : start) : undefined, relativeStart,
      end: packets ? count : end ? time(relativeEnd ? end.slice(1) : end) : undefined, relativeEnd, packets };
  });
}

/** Rescale microseconds with FFprobe's AV_ROUND_NEAR_INF, keeping half ticks exact. */
export function readIntervalTicks(target: number, timeBase: string): number {
  const [numerator, denominator] = timeBase.split("/").map(BigInt);
  const scaled = BigInt(Math.round(Math.abs(target) * 1e6)) * denominator!;
  const divisor = 1000000n * numerator!;
  return Number((scaled + divisor / 2n) / divisor) * Math.sign(target);
}

/** Keep replayable packet descriptors in caller backing, with only one head per stream resident. */
export async function readPacketIntervals(
  packets: Iterable<MediaProbePacket> | AsyncIterable<MediaProbePacket>, intervals: readonly ReadInterval[],
  context: CommandContext, budget: MediaBudgetTracker, retain: (close: () => Promise<void>) => void,
  startTime: string | undefined, selectedIndices?: ReadonlySet<number>, pcm?: { sampleRate: number; blockAlign: number },
  frames?: Iterable<MediaProbeFrame> | AsyncIterable<MediaProbeFrame>,
  video?: { time_base: string; format_name: string }, prefixPackets?: number
): Promise<{ packets: AsyncIterable<MediaProbePacket>; counts: Map<number, number>; frames: AsyncIterable<MediaProbeFrame>; frameCounts: Map<number, number> }> {
  const storage = new PagedStorage(context);
  retain(storage.close.bind(storage));
  type Head = { position: number; next: number; packet: MediaProbePacket };
  const streams = new Map<number, { first: number; last: number; type: string; head: Head | undefined; seek?: { target: number; position: number } }>();
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  let steps = 0;
  async function checkpoint() {
    context.signal.throwIfAborted(); budget.checkCpu();
    if (++steps % 256 === 0) await yieldTurn(context.signal);
  }
  async function read(position: number): Promise<Head | undefined> {
    if (!position) return;
    await checkpoint();
    const bytes = await storage.read(position, 16), header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    return { position, next: header.getFloat64(0, true), packet: JSON.parse(decoder.decode(await storage.read(position + 16, header.getFloat64(8, true))), restoreStoredTicks) as MediaProbePacket };
  }
  let remainingPackets = prefixPackets;
  for await (const packet of packets) {
    await checkpoint();
    if (remainingPackets !== undefined && remainingPackets-- <= 0) break;
    const body = encoder.encode(JSON.stringify(packet, (_key, value) => typeof value === "bigint" ? String(value) : value)), position = storage.allocate(16 + body.length);
    const header = new Uint8Array(16);
    new DataView(header.buffer).setFloat64(8, body.length, true);
    await storage.write(position, header); await storage.write(position + 16, body);
    const stream = streams.get(packet.stream_index);
    if (stream) {
      const link = new Uint8Array(8); new DataView(link.buffer).setFloat64(0, position, true);
      await storage.write(stream.last, link); stream.last = position;
    } else {
      budget.checkStreams(streams.size + 1);
      streams.set(packet.stream_index, { first: position, last: position, type: packet.codec_type, head: undefined });
    }
  }
  const ordered = [...streams.entries()].sort(([a], [b]) => a - b);
  const selected = selectedIndices ?? new Set(ordered.map(([index]) => index));
  const primary = ordered.find(([index, stream]) => selected.has(index) && stream.type === "video")
    ?? ordered.find(([index]) => selected.has(index));
  const counts = new Map<number, number>();
  // PCM seeks establish a new packet grid at the requested sample, even between
  // the demuxer's original packet boundaries. The payload stays in the input.
  const pcmFirst = pcm && ordered[0] ? (await read(ordered[0][1].first))!.packet : undefined;
  const pcmLast = pcm && ordered[0] ? (await read(ordered[0][1].last))!.packet : undefined;
  function pcmHead(pts: number): Head | undefined {
    if (!pcm || !pcmFirst || !pcmLast) return;
    const pos = Number(pcmFirst.pos) + pts * pcm.blockAlign;
    const remaining = Number(pcmLast.pos) + Number(pcmLast.size) - pos;
    if (remaining <= 0) return;
    const size = Math.min(Number(pcmFirst.size), remaining);
    const duration = Math.floor(size / pcm.blockAlign);
    const time = (pts / pcm.sampleRate).toFixed(6);
    return { position: 0, next: 0, packet: { ...pcmFirst, pts, dts: pts, pts_time: time, dts_time: time,
      pos: String(pos), size: String(size), duration, duration_time: (duration / pcm.sampleRate).toFixed(6) } };
  }
  // Frame descriptors and packet membership live in caller backing, including
  // for one-shot sources. Replaying each interval preserves presentation order
  // and duplicates without retaining all selected frames in working memory.
  let frameFirst = 0, frameLast = 0, outputFirst = 0, outputLast = 0;
  let intervalFrameFirst = 0, previousFrameFirst = 0, previousFrameLast = 0;
  let previousSelection: string | undefined;
  const membership = new Map<number, { positions: IntegerTable; times: IntegerTable; untimed?: bigint; firstDts: number | bigint; lastDts: number | bigint }>();
  const frameCounts = new Map<number, number>();
  let intervalId = 1n;
  async function storeFrame(frame: MediaProbeFrame, previous: number): Promise<number> {
    const body = encoder.encode(JSON.stringify(frame, (_key, value) => typeof value === "bigint" ? String(value) : value)), position = storage.allocate(16 + body.length);
    const header = new Uint8Array(16);
    new DataView(header.buffer).setFloat64(8, body.length, true);
    await storage.write(position, header); await storage.write(position + 16, body);
    if (previous) {
      const link = new Uint8Array(8); new DataView(link.buffer).setFloat64(0, position, true);
      await storage.write(previous, link);
    }
    return position;
  }
  async function* storedFrames(first: number, last = 0): AsyncGenerator<MediaProbeFrame> {
    for (let position = first; position;) {
      await checkpoint();
      const bytes = await storage.read(position, 16), header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      yield JSON.parse(decoder.decode(await storage.read(position + 16, header.getFloat64(8, true))), restoreStoredTicks) as MediaProbeFrame;
      if (position === last) break;
      position = header.getFloat64(0, true);
    }
  }
  let remainingFrames = prefixPackets;
  for await (const frame of frames ?? []) {
    await checkpoint();
    if (remainingFrames !== undefined && remainingFrames-- <= 0) break;
    frameLast = await storeFrame(frame, frameLast);
    frameFirst ||= frameLast;
    if (!membership.has(frame.stream_index)) {
      budget.checkStreams(membership.size + 1);
      membership.set(frame.stream_index, { positions: new IntegerTable(storage), times: new IntegerTable(storage), firstDts: Infinity, lastDts: -Infinity });
    }
  }
  async function appendFrame(frame: MediaProbeFrame) {
    outputLast = await storeFrame(frame, outputLast);
    outputFirst ||= outputLast;
    intervalFrameFirst ||= outputLast;
    frameCounts.set(frame.stream_index, (frameCounts.get(frame.stream_index) ?? 0) + 1);
  }
  async function finishFrames(selection: string) {
    // The same starting packet heads and boundary rules select the same frames,
    // including their flushed DTS. Keep only the last selection's backed span.
    if (!pcm && selection === previousSelection) {
      for await (const frame of storedFrames(previousFrameFirst, previousFrameLast)) await appendFrame(frame);
    } else if (!pcm) for await (const frame of storedFrames(frameFirst)) {
      const index = membership.get(frame.stream_index)!;
      // Subtitle packet ticks and AVSubtitle microseconds differ; use their
      // shared presentation time for membership without changing public fields.
      const pts = frame.media_type === "subtitle" ? Math.round(Number(frame.pts_time) * 1e6) : frame.pts;
      const mark = frame.pkt_pos !== undefined && Number(frame.pkt_pos) >= 0
        ? await index.positions.get(BigInt(frame.pkt_pos))
        : pts === undefined ? index.untimed : await index.times.get(BigInt.asUintN(64, BigInt(pts)));
      if (mark !== intervalId) continue;
      if (frame.pkt_dts !== undefined && (frame.pkt_dts < index.firstDts || frame.pkt_dts > index.lastDts)) {
        // Flushing at the interval boundary has no unread packet DTS.
        const { pkt_dts: ignoredDts, pkt_dts_time: ignoredTime, ...flushed } = frame;
        await appendFrame(flushed);
      } else await appendFrame(frame);
    }
    previousSelection = selection;
    previousFrameFirst = intervalFrameFirst;
    previousFrameLast = outputLast;
    intervalFrameFirst = 0;
    for (const index of membership.values()) { index.firstDts = Infinity; index.lastDts = -Infinity; }
    intervalId++;
  }
  async function seek(stream: (typeof ordered)[number][1], target: number) {
    if (pcm) {
      stream.head = pcmHead(Math.max(0, Math.round(target * pcm.sampleRate)));
      return;
    }
    if (stream.seek?.target === target) {
      stream.head = await read(stream.seek.position);
      return;
    }
    let chosen = await read(stream.first);
    let ticks: number | undefined;
    if (video) {
      ticks = readIntervalTicks(target, video.time_base);
      // The Y4M demuxer backs up one tick for AVSEEK_FLAG_BACKWARD.
      if (video.format_name === "yuv4mpegpipe") ticks = Math.max(0, ticks - 1);
    }
    for (let head = chosen; head; head = await read(head.next)) {
      const beforeTarget = ticks === undefined ? Number(head.packet.pts_time) <= target
        : head.packet.pts !== undefined && head.packet.pts <= ticks;
      if (beforeTarget && head.packet.flags.includes("K")) chosen = head;
    }
    // One saved position per stream bounds memory independently of the number
    // of targets. Reuse it across counting and output without assuming sorted PTS.
    stream.seek = { target, position: chosen?.position ?? 0 };
    stream.head = chosen;
  }
  async function* scan(finishInterval?: (selection: string) => Promise<void>): AsyncGenerator<MediaProbePacket> {
    for (const [, stream] of ordered) stream.head = pcm ? pcmHead(0) : await read(stream.first);
    // FFprobe starts from container time; unread packets cannot establish it.
    let current = startTime === undefined ? undefined : Number(startTime);
    for (const interval of intervals) {
      if (interval.relativeStart && current === undefined)
        throw new Error("Could not seek to relative position since current timestamp is not defined");
      if (interval.start !== undefined && primary) {
        await seek(primary[1], interval.start + (interval.relativeStart ? current! : 0));
        const target = primary[1].head ? Number(primary[1].head.packet.dts_time) : 0;
        for (const [, stream] of ordered) if (stream !== primary[1]) await seek(stream, target);
      }
      const selection = finishInterval && !pcm ? JSON.stringify([
        ordered.map(([, stream]) => stream.head?.position ?? 0), interval.end, interval.relativeEnd, interval.packets
      ]) : "";
      let count = 0, end = interval.end;
      let first = true;
      while (true) {
        if (pcm) await checkpoint();
        let next: (typeof ordered)[number] | undefined;
        for (const entry of ordered) {
          if (!entry[1].head) continue;
          const packet = entry[1].head.packet, best = next?.[1].head?.packet;
          // MOV prefers physical interleaving for timestamps within one second.
          const delta = best ? Number(packet.dts_time) - Number(best.dts_time) : 0;
          if (!best || delta < -1 || Math.abs(delta) < 1 && Number(packet.pos) < Number(best.pos)) next = entry;
        }
        if (!next) break;
        const packet = next[1].head!.packet;
        next[1].head = pcm ? pcmHead(Number(packet.pts!) + Math.ceil(Number(packet.size) / pcm.blockAlign)) : await read(next[1].head!.next);
        if (!selected.has(next[0])) continue;
        const timestamp = packet.pts_time ?? packet.dts_time;
        if (timestamp !== undefined) current = Number(timestamp);
        if (first && current !== undefined) {
          if (interval.relativeEnd && !interval.packets && end !== undefined) end += current;
          first = false;
        }
        if (end !== undefined && (interval.packets ? count >= end : current !== undefined && Math.round(current * 1e6) >= Math.round(end * 1e6))) break;
        count++;
        yield packet;
      }
      await finishInterval?.(selection);
    }
  }
  // Counts and output replay the same selection, without collecting packet rows.
  for await (const packet of scan(finishFrames)) {
    counts.set(packet.stream_index, (counts.get(packet.stream_index) ?? 0) + 1);
    const index = membership.get(packet.stream_index);
    if (!index) continue;
    if (packet.dts !== undefined) {
      if (packet.dts < index.firstDts) index.firstDts = packet.dts;
      if (packet.dts > index.lastDts) index.lastDts = packet.dts;
    }
    if (pcm) {
      for await (const template of storedFrames(frameFirst)) {
        if (template.stream_index !== packet.stream_index) continue;
        await appendFrame({ ...template, pts: packet.pts!, pts_time: packet.pts_time!,
          pkt_dts: packet.dts!, pkt_dts_time: packet.dts_time!,
          best_effort_timestamp: packet.pts!, best_effort_timestamp_time: packet.pts_time!,
          duration: packet.duration!, duration_time: packet.duration_time!,
          pkt_duration: packet.duration!, pkt_duration_time: packet.duration_time!,
          pkt_pos: packet.pos, pkt_size: packet.size, nb_samples: packet.duration });
        break;
      }
    } else {
      if (Number(packet.pos) >= 0) await index.positions.set(BigInt(packet.pos), intervalId);
      if (packet.pts !== undefined) {
        const pts = packet.codec_type === "subtitle" ? Math.round(Number(packet.pts_time) * 1e6) : packet.pts;
        await index.times.set(BigInt.asUintN(64, BigInt(pts)), intervalId);
      } else if (!(Number(packet.pos) >= 0)) index.untimed = intervalId;
    }
  }
  return { packets: { [Symbol.asyncIterator]: scan }, counts,
    frames: { [Symbol.asyncIterator]: () => storedFrames(outputFirst) }, frameCounts };
}
