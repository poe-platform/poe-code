import { probeOggStreamSource, scanOggPages, type AudioProbeSource } from "@poe-code/audio-ast";
import { probeOggStreamMetadata, type MediaBudgetTracker, type MediaProbeFrame, type MediaProbePacket,
  type MediaProbeSourceRecords, type MediaProbeStream } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { OggIndex } from "./ogg-index.js";

/** Read packet TOCs without retaining audio payloads or a whole-file sample list. */
export async function probeOggOpusRecords(source: AudioProbeSource, index: OggIndex,
  options: { filename: string; signal: AbortSignal; budget: MediaBudgetTracker; showPackets: boolean; showFrames: boolean }
): Promise<MediaProbeSourceRecords | undefined> {
  const { budget, signal } = options;
  const streams: MediaProbeStream[] = [];
  const logical = new Map<number, { index: number; preSkip: number }>();
  let format: MediaProbeSourceRecords["format"];
  for await (const stream of index.streams()) {
    signal.throwIfAborted(); budget.checkCpu();
    const audio = await probeOggStreamSource({ head: stream.head!, comments: stream.comments,
      granule: stream.granule, size: stream.size }, { signal, onComment() {} });
    if (audio.codec !== "opus") { budget.releaseMemory(streams.length * 1024); return undefined; }
    const head = await stream.head!.read(0, 19);
    const preSkip = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint16(10, true);
    budget.allocateMemory(1024);
    const metadata = probeOggStreamMetadata(audio, source.size, { filename: options.filename });
    format ??= metadata.format;
    logical.set(stream.serial, { index: streams.length, preSkip });
    streams.push({ ...metadata.streams[0]!, index: streams.length });
  }

  async function* records(): AsyncGenerator<{ packet: MediaProbePacket; frame?: MediaProbeFrame }> {
    const states = new Map([...logical].map(([serial, stream]) => [serial, {
      ...stream, ordinal: 0, size: 0, position: 0, page: 0, prefix: new Uint8Array(2)
    }]));
    for await (const page of scanOggPages(source, { signal, checkpoint: async () => {
      budget.checkCpu(); await yieldTurn(signal);
    } })) {
      const state = states.get(page.serial)!;
      let offset = page.payloadOffset, last = -1;
      for (let i = 0; i < page.lacing.length; i++) if (page.lacing[i]! < 255) last = i;
      for (const [i, length] of page.lacing.entries()) {
        signal.throwIfAborted(); budget.checkCpu();
        if (!state.size) state.page = page.offset;
        if (state.ordinal >= 2 && state.size < 2 && length) {
          state.prefix.set(await source.read(offset, Math.min(length, 2 - state.size)), state.size);
        }
        state.size += length; offset += length;
        if (length === 255) continue;
        const size = state.size, pos = String(state.page);
        state.size = 0;
        if (state.ordinal++ < 2) continue;
        budget.checkSamples(state.ordinal - 2);
        if (!size) throw new Error("Empty Opus packet");
        const toc = state.prefix[0]!, config = toc >>> 3;
        const frameSamples = config >= 16 ? 120 * 2 ** (config & 3)
          : config >= 12 ? 480 * 2 ** (config & 1) : [480, 960, 1920, 2880][config & 3]!;
        const frameCount = (toc & 3) === 0 ? 1 : (toc & 3) === 3 ? (size > 1 ? state.prefix[1]! & 63 : 0) : 2;
        const samples = frameSamples * frameCount;
        if (!samples || samples > 5760) throw new Error("Invalid Opus packet duration");
        const pts = state.position - state.preSkip;
        state.position += samples;
        const padding = page.flags & 4 && i === last ? state.position - Number(page.granule) : 0;
        if (!Number.isSafeInteger(padding) || padding < 0 || padding > samples) throw new Error("Invalid Opus final granule");
        const duration = samples - padding, skip = Math.min(duration, Math.max(0, -pts));
        const time = (pts / 48000).toFixed(6), durationTime = (duration / 48000).toFixed(6);
        const packet: MediaProbePacket = {
          codec_type: "audio", stream_index: state.index, pts, pts_time: time, dts: pts, dts_time: time,
          duration, duration_time: durationTime, size: String(size), pos, flags: "K__",
          ...(state.ordinal === 3 && state.preSkip || padding ? { side_data_list: [{
            side_data_type: "Skip Samples", skip_samples: state.ordinal === 3 ? state.preSkip : 0,
            discard_padding: padding, skip_reason: 0, discard_reason: 0
          }] } : {})
        };
        if (duration <= skip) { yield { packet }; continue; }
        const framePts = pts + skip, frameTime = (framePts / 48000).toFixed(6);
        const stream = streams[state.index]!;
        yield { packet, frame: {
          media_type: "audio", stream_index: state.index, key_frame: 1,
          pts: framePts, pts_time: frameTime, pkt_dts: framePts, pkt_dts_time: frameTime,
          best_effort_timestamp: framePts, best_effort_timestamp_time: frameTime,
          pkt_duration: duration - skip, pkt_duration_time: ((duration - skip) / 48000).toFixed(6),
          pkt_pos: pos, pkt_size: String(size), nb_samples: duration - skip,
          sample_fmt: stream.sample_fmt, channels: stream.channels, channel_layout: stream.channel_layout
        } };
      }
    }
  }

  const counts = streams.map(() => ({ packets: 0, frames: 0 }));
  for await (const { packet, frame } of records()) {
    counts[packet.stream_index]!.packets++;
    if (frame) counts[packet.stream_index]!.frames++;
  }
  return {
    format: { ...format!, nb_streams: streams.length }, chapters: [],
    streams: streams.map((stream, i) => ({ ...stream,
      nb_read_packets: String(counts[i]!.packets), nb_read_frames: String(counts[i]!.frames) })),
    ...(options.showPackets ? { packets: (async function* () {
      for await (const { packet } of records()) yield packet;
    })() } : {}),
    ...(options.showFrames ? { frames: (async function* () {
      for await (const { frame } of records()) if (frame) yield frame;
    })() } : {})
  };
}
