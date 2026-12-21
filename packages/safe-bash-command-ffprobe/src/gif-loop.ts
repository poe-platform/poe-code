import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { isFsError } from "@poe-code/safe-fs/contracts";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { MediaBudgetTracker, MediaProbeFrame, MediaProbeSource, MediaProbeSourceRecords } from "@poe-code/mp4-ast";
import { isNetworkInput, resolveInputPath } from "./input-path.js";
import { isStdin } from "./probe.js";

/** Seekable GIF replay keeps one read window, irrespective of the iteration count. */
export async function probeGifLoops(context: CommandContext, filename: string, budget: MediaBudgetTracker,
  records: { showPackets: boolean; showFrames: boolean; countPackets: boolean; countFrames: boolean },
  retain: (close: () => Promise<void>) => void): Promise<(MediaProbeSourceRecords & { packetSource: MediaProbeSource }) | undefined> {
  if (isStdin(filename) || isNetworkInput(filename) || filename.startsWith("data:") || filename.startsWith("concat:") || filename.startsWith("concatf:")) return undefined;
  const input = resolveInputPath(context.cwd, filename);
  const handle = await openFuseFile(context.fs, input.path, { flag: "r", signal: context.signal });
  retain(handle.release);
  try {
    if ((await context.fs.fileInfo?.(handle.ino, handle.fh, { signal: context.signal }))?.seekable === false) return undefined;
  } catch (error) { if (isFsError(error, "ENOTSUP")) return undefined; throw error; }
  const stat = await context.fs.getattr(handle.ino, handle.fh, { signal: context.signal });
  if (stat.size < 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid media source size");
  const start = input.start ?? 0;
  const size = Math.max(0, Math.min(Number(stat.size), input.endExclusive ?? Number(stat.size)) - start);
  context.inputBudget?.check(size); budget.checkInputBytes(size);
  // Reject other formats before reserving a GIF replay window.
  if (size < 13) return undefined;
  budget.allocateMemory(12);
  try {
    const signature = new Uint8Array(6);
    let filled = 0;
    while (filled < signature.length) {
      context.signal.throwIfAborted(); budget.checkCpu();
      const chunk = await context.fs.read(handle.ino, handle.fh, BigInt(start + filled), signature.length - filled, { signal: context.signal });
      context.signal.throwIfAborted();
      if (!chunk.length || chunk.length > signature.length - filled) throw new Error("Truncated GIF header");
      signature.set(chunk, filled); filled += chunk.length;
    }
    const magic = new TextDecoder().decode(signature);
    if (magic !== "GIF87a" && magic !== "GIF89a") return undefined;
  } finally { budget.releaseMemory(12); }
  const capacity = Math.min(65536, size);
  budget.allocateMemory(capacity * 2);
  retain(async () => { budget.releaseMemory(capacity * 2); });
  const buffer = new Uint8Array(capacity);
  let windowStart = -1, windowLength = 0, reads = 0;
  const source: MediaProbeSource = { size, async read(offset, length) {
    context.signal.throwIfAborted(); budget.checkCpu();
    if (++reads % 256 === 0) await yieldTurn(context.signal);
    if (offset < 0 || length < 0 || length > capacity || offset + length > size) throw new Error("Truncated GIF data block");
    if (offset < windowStart || offset + length > windowStart + windowLength) {
      windowStart = offset; windowLength = 0;
      const requested = Math.min(Math.max(length, 4096), size - offset);
      while (windowLength < requested) {
        const chunk = await context.fs.read(handle.ino, handle.fh, BigInt(start + offset + windowLength), requested - windowLength, { signal: context.signal });
        context.signal.throwIfAborted();
        if (!chunk.length || chunk.length > requested - windowLength) throw new Error("Truncated GIF data block");
        buffer.set(chunk, windowLength); windowLength += chunk.length;
      }
    }
    return buffer.subarray(offset - windowStart, offset - windowStart + length);
  } };
  const header = await source.read(0, 13);
  const signature = new TextDecoder().decode(header.subarray(0, 6));
  if (signature !== "GIF87a" && signature !== "GIF89a") return undefined;
  const width = header[6]! | header[7]! << 8, height = header[8]! | header[9]! << 8;
  if (!width || !height) throw new Error("Invalid GIF dimensions");
  const firstBlock = 13 + (header[10]! & 128 ? 3 * (1 << ((header[10]! & 7) + 1)) : 0);
  const aspect = header[12]!;
  let iterations = 1, frameCount = 0, duration = 0;
  async function* scan(metadata = false) {
    let at = firstBlock, position = 0, delay = 0, foundStart = false, foundEnd = false;
    while (at < size) {
      context.signal.throwIfAborted(); budget.checkCpu();
      const marker = (await source.read(at++, 1))[0];
      if (marker === 0x3b) break;
      // Match the native parser: initial images coalesce until an extension.
      if (foundEnd && (marker === 0x21 || marker === 0x2c && foundStart)) {
        yield { position, size: at - 1 - position, delay: delay || 10 };
        position = at - 1;
        foundEnd = false;
      }
      if (marker === 0x21) {
        foundStart = true;
        const label = (await source.read(at++, 1))[0];
        if (label === 0xf9) {
          const control = await source.read(at, 6);
          if (control[0] !== 4 || control[5] !== 0) throw new Error("Invalid GIF graphic control extension");
          delay = control[2]! | control[3]! << 8;
          if (metadata) duration += delay || 10;
        } else if (label === 0xff && (await source.read(at, 1))[0] === 11) {
          const app = await source.read(at + 1, 11);
          const name = new TextDecoder().decode(app);
          if (name === "NETSCAPE2.0" || name === "ANIMEXTS1.0") {
            const loop = await source.read(at + 12, 4);
            if (loop[0] === 3 && loop[1] === 1) iterations = (loop[2]! | loop[3]! << 8) || Infinity;
          }
        }
      } else if (marker === 0x2c) {
        const descriptor = await source.read(at, 9), flags = descriptor[8]!;
        at += 10 + (flags & 128 ? 3 * (1 << ((flags & 7) + 1)) : 0);
      } else throw new Error("Invalid GIF block");
      while (true) {
        const length = (await source.read(at++, 1))[0]!;
        if (at + length > size) throw new Error("Truncated GIF data block");
        at += length;
        if (!length) break;
      }
      if (marker === 0x2c) {
        foundEnd = true;
        if (metadata) frameCount++;
      }
    }
    if (foundEnd) yield { position, size: size - position, delay: delay || 10 };
  }
  let count = 0, interval = 0, previousDelay = 0;
  for await (const packet of scan(true)) {
    if (count++) interval = gcd(interval, previousDelay);
    previousDelay = packet.delay;
    budget.checkSamples(count);
  }
  if (!count) throw new Error("GIF contains no frames");
  const reading = records.showPackets || records.showFrames || records.countPackets || records.countFrames;
  const plays = reading ? iterations : 1;
  let counted = false;
  async function* packets(account: boolean) {
    let pts = 0, samples = 0;
    for (let pass = 0; pass < plays; pass++) {
      for await (const packet of scan()) {
        budget.checkSamples(++samples);
        if (account) budget.recordFrame(width, height);
        budget.checkDuration((pts + packet.delay) / 100);
        const time = (pts / 100).toFixed(6);
        yield { codec_type: "video" as const, stream_index: 0, pts, dts: pts, pts_time: time, dts_time: time,
          duration: packet.delay, duration_time: (packet.delay / 100).toFixed(6),
          pos: String(packet.position), size: String(packet.size), flags: packet.position === 0 ? "K__" : "___" };
        pts += packet.delay;
      }
    }
    if (account) counted = true;
  }
  async function* frames(): AsyncGenerator<MediaProbeFrame> {
    for await (const packet of packets(!records.showPackets)) {
      yield { media_type: "video", stream_index: 0, key_frame: packet.pos === "0" ? 1 : 0,
        pts: packet.pts, pts_time: packet.pts_time, pkt_dts: packet.dts, pkt_dts_time: packet.dts_time,
        best_effort_timestamp: packet.pts, best_effort_timestamp_time: packet.pts_time,
        duration: packet.duration, duration_time: packet.duration_time, pkt_pos: packet.pos, pkt_size: packet.size,
        width, height, pix_fmt: "bgra", pict_type: packet.pos === "0" ? "I" : "P", interlaced_frame: 0, top_field_first: 0,
        ...(aspect ? { sample_aspect_ratio: `${(aspect + 15) / gcd(aspect + 15, 64)}:${64 / gcd(aspect + 15, 64)}` } : {}) };
    }
  }
  const mean = Math.floor(duration / frameCount), averageDivisor = gcd(100, mean), nominalDivisor = gcd(100, interval || previousDelay);
  return {
    packetSource: source,
    streams: { async *[Symbol.asyncIterator]() {
      if (reading && !counted) for await (const ignoredPacket of packets(true)) { /* Count without retaining records. */ }
      yield { index: 0, codec_name: "gif", codec_long_name: "GIF (Graphics Interchange Format)", codec_type: "video",
        codec_tag_string: "[0][0][0][0]", codec_tag: "0x0000", width, height, coded_width: width, coded_height: height,
        has_b_frames: 0, pix_fmt: "bgra", level: -99, r_frame_rate: `${100 / nominalDivisor}/${(interval || previousDelay) / nominalDivisor}`,
        avg_frame_rate: `${100 / averageDivisor}/${mean / averageDivisor}`, time_base: "1/100", start_pts: 0, start_time: "0.000000",
        duration_ts: duration, duration: (duration / 100).toFixed(6), nb_frames: String(frameCount),
        nb_read_packets: String(count * plays), nb_read_frames: String(count * plays), disposition: {},
        ...(aspect ? { sample_aspect_ratio: `${(aspect + 15) / gcd(aspect + 15, 64)}:${64 / gcd(aspect + 15, 64)}`,
          display_aspect_ratio: `${width * (aspect + 15) / gcd(width * (aspect + 15), height * 64)}:${height * 64 / gcd(width * (aspect + 15), height * 64)}` } : {}) };
    } },
    format: { filename, nb_streams: 1, nb_programs: 0, nb_stream_groups: 0, format_name: "gif",
      format_long_name: "CompuServe Graphics Interchange Format (GIF)", start_time: "0.000000", duration: (duration / 100).toFixed(6),
      size: String(size), bit_rate: duration ? String(Math.floor(size * 800 / duration)) : undefined, probe_score: 100 },
    chapters: [], packets: records.showPackets ? packets(true) : undefined, frames: records.showFrames ? frames() : undefined
  };
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}
