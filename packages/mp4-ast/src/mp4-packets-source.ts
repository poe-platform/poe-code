import { h264UnregisteredSeiSteps } from './h264-sei.js';
import { opusPacketDuration } from "./opus.js";
import { composeDisplayMatrices } from "./display-matrix.js";
import { probeMp4TimecodeSource } from "./mp4-timecode-reference.js";
import { decodeMp4Timecode } from "./mp4-timecode-sample.js";
import { h264FieldOrderSteps } from './h264-field-order.js';
import { buildProbeStream, type ProbeSampleStats } from './probe-stream.js';
import { Mp4FrameRate } from './mp4-frame-rate.js';
import { mp4ChapterTrackIds, mp4SourceText, probeMp4MetadataSource } from './mp4-metadata-source.js';
import { mp4ForcedSubtitleRole } from './mp4-metadata.js';
import { scanMp4CodecDescriptions } from './mp4-codec-source.js';
import { probeChannelLayout, probeSampleFormat, type Mp4CodecMetadata } from './mp4-codec-metadata.js';
import { BinaryReader, bytesEqual, IDENTITY_MATRIX, rotationFromMatrix, unpackIsoLanguage } from './binary.js';
import { scanMp4Boxes, type Mp4BoxSpan } from './mp4-source.js';
import { mp4SegmentTimeSteps, scanMp4Fragment, type Mp4FragmentDefaults } from './mp4-fragment-source.js';
import { consumeMp4SampleSteps, readMp4SampleRange, scanMp4SampleTable, type Mp4SampleScanOptions, type Mp4SampleSpan, type Mp4SampleTables } from './mp4-sample-source.js';
import { MediaBudgetTracker, type MediaProbePacket, type MediaProbeFrame, type MediaProbeSource, type MediaResourceLimits, type MediaTrackType, type MediaProbeSourceStream, type MediaProbeSourceRecords, type MediaProbeText } from './types.js';

export interface Mp4PacketScanOptions extends Omit<Mp4SampleScanOptions, 'type' | 'syncSamples'> {
  readonly useTfdt?: boolean | undefined;
  readonly limits?: MediaResourceLimits;
  readonly advancedEditList?: boolean;
  readonly ignoreEditList?: boolean;
  /** A fresh caller-owned membership index for each track; its lifetime belongs to the caller. */
  readonly syncSamples?: (trackIndex: number) => Mp4SampleScanOptions['syncSamples'] | Promise<Mp4SampleScanOptions['syncSamples']>;
}

type ProbeSample = {
  sample: Pick<Mp4SampleSpan, 'pts' | 'dts' | 'duration' | 'size' | 'isKeyframe' | 'offset'>;
  frameDts?: number | undefined;
  sideData?: MediaProbeFrame['side_data_list'];
  discard?: boolean;
  unknownPacketDuration?: boolean;
  skipSamples?: number;
  nbSamples?: number;
  track: { index: number; type: MediaTrackType; timescale: number; width: number | undefined; height: number | undefined; codec: Mp4CodecMetadata | undefined };
};

/** Replay packet descriptors without retaining tracks, boxes, table rows or payloads. */
export async function* scanMp4Packets(source: MediaProbeSource, options: Mp4PacketScanOptions = {}): AsyncGenerator<MediaProbePacket, void> {
  for await (const record of scanProbeRecords(source, options, 'packets')) {
    if (!('sample' in record)) continue;
    const { sample, track } = record;
    const scale = Math.max(1, track.timescale);
    yield { codec_type: track.type, stream_index: track.index, pts: sample.pts, pts_time: (sample.pts / scale).toFixed(6), dts: sample.dts, dts_time: (sample.dts / scale).toFixed(6), duration: record.unknownPacketDuration ? undefined : sample.duration, duration_time: record.unknownPacketDuration ? undefined : (sample.duration / scale).toFixed(6), size: String(sample.size), pos: String(sample.offset), flags: `${sample.isKeyframe ? 'K' : '_'}${record.discard ? 'D' : '_'}_`,
      ...(record.skipSamples ? { side_data_list: [{ side_data_type: 'Skip Samples', skip_samples: record.skipSamples, discard_padding: 0, skip_reason: 0, discard_reason: 0 }] } : {}) };
  }
}

/** Replay frame descriptors with bounded scalar codec metadata; no media decoding. */
export async function* scanMp4Frames(source: MediaProbeSource, options: Mp4PacketScanOptions = {}): AsyncGenerator<MediaProbeFrame, void> {
  for await (const record of scanProbeRecords(source, options, 'frames')) {
    if (!('sample' in record)) continue;
    const { sample, track, frameDts } = record;
    if (track.type === 'data') continue;
    const scale = Math.max(1, track.timescale), ptsTime = (sample.pts / scale).toFixed(6);
    yield { ...(record.sideData?.length ? { side_data_list: record.sideData } : {}),
      media_type: track.type, stream_index: track.index, key_frame: sample.isKeyframe ? 1 : 0,
      pts: sample.pts, pts_time: ptsTime,
      ...(frameDts === undefined ? {} : { pkt_dts: frameDts, pkt_dts_time: (frameDts / scale).toFixed(6) }),
      best_effort_timestamp: sample.pts, best_effort_timestamp_time: ptsTime,
      duration: sample.duration, duration_time: (sample.duration / scale).toFixed(6), pkt_size: String(sample.size),
      pkt_pos: String(sample.offset),
      width: track.width, height: track.height,
      ...(track.type === 'video' && track.codec?.sarWidth && track.codec?.sarHeight
        ? { sample_aspect_ratio: `${track.codec.sarWidth}:${track.codec.sarHeight}` } : {}),
      pix_fmt: track.type === 'video' ? track.codec?.pixFmt : undefined,
      ...(track.type === 'video' && track.codec?.colorTransfer ? { color_transfer: track.codec.colorTransfer } : {}),
      ...(track.type === 'video' && track.codec?.colorRange ? { color_range: track.codec.colorRange } : {}),
      ...(track.type === 'video' && track.codec?.colorSpace ? { color_space: track.codec.colorSpace } : {}),
      ...(track.type === 'video' && track.codec?.colorPrimaries ? { color_primaries: track.codec.colorPrimaries } : {}),
      ...(track.type === 'video' && track.codec?.chromaLocation ? { chroma_location: track.codec.chromaLocation } : {}),
      pict_type: undefined,
      sample_fmt: probeSampleFormat(track.type, track.codec?.codecName ?? (track.type === 'video' ? 'h264' : 'aac')),
      nb_samples: track.type === 'audio'
        ? record.nbSamples ?? (track.codec?.codecName === 'amr_nb' || track.codec?.codecName === 'amr_wb'
          ? (track.codec.codecName === 'amr_nb' ? 160 : 320) - (record.skipSamples ?? 0)
          : track.codec?.samplesPerFrame === undefined ? sample.duration : track.codec.samplesPerFrame - (record.skipSamples ?? 0))
        : undefined, channels: track.type === 'audio' ? (track.codec?.channels ?? 2) : undefined,
      channel_layout: track.type === 'audio' ? probeChannelLayout(track.codec) : undefined };
  }
}

async function* scanProbeRecords(source: MediaProbeSource, options: Mp4PacketScanOptions, mode: 'packets' | 'frames' | 'streams' | 'summary'): AsyncGenerator<ProbeSample | MediaProbeSourceStream, { duration: number; start: number; presentationDuration: number; tracks: number }> {
  options.signal?.throwIfAborted();
  const withCodec = mode === 'frames' || mode === 'streams';
  const budget = options.budget ?? new MediaBudgetTracker(options.limits), work = { budget, ...(options.signal ? { signal: options.signal } : {}), ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}) };
  budget.checkInputBytes(source.size);
  const read = async (box: Mp4BoxSpan | undefined, length: number) => new BinaryReader(box ? await readMp4SampleRange(source, box.payloadOffset, Math.min(length, box.payloadSize), work) : new Uint8Array());
  async function first(parent: Mp4BoxSpan | undefined, type: string): Promise<Mp4BoxSpan | undefined> {
    if (!parent?.children) return;
    for await (const box of scanMp4Boxes(source, { ...parent.children, ...work })) if (box.type === type) return box;
  }
  let moov: Mp4BoxSpan | undefined, ftyp: Mp4BoxSpan | undefined, styp: Mp4BoxSpan | undefined, fragmented = false;
  for await (const box of scanMp4Boxes(source, work)) {
    if (box.type === 'moov' && !moov) moov = box;
    if (box.type === 'ftyp' && !ftyp) ftyp = box;
    if (box.type === 'styp' && !styp) styp = box;
    if (box.type === 'moof') fragmented = true;
  }
  const brand = ftyp ?? styp;
  const isQuickTime = !brand || (mode === 'streams' && brand.payloadSize >= 8 && (await read(brand, 4)).readFourCC() === 'qt  ');
  if (!moov) throw new Error("Invalid MP4/ISOBMFF file: missing 'moov' atom");
  const mvhd = await first(moov, 'mvhd'), movie = await read(mvhd, withCodec ? 84 : 32);
  let movieTimescale = 1000, movieDuration = 0;
  let movieMatrix = IDENTITY_MATRIX;
  if ((mvhd?.payloadSize ?? 0) >= 20) {
    const version = movie.readU8(); movie.skip(3 + (version === 1 ? 16 : 8));
    movieTimescale = movie.readU32BE() || 1000; movieDuration = version === 1 ? movie.readU64BE() : movie.readU32BE();
    if (withCodec && movie.remaining >= 52) {
      movie.skip(16);
      movieMatrix = Array.from({ length: 9 }, () => movie.readI32BE());
    }
  }
  const chapterTrackIds = await mp4ChapterTrackIds(source, moov, work);
  const mvex = await first(moov, 'mvex');
  let trackIndex = 0, maxDuration = movieDuration / Math.max(1, movieTimescale), formatStart = Infinity, formatEnd = -Infinity;
  async function* scanTrack(trak: Mp4BoxSpan, index: number): AsyncGenerator<ProbeSample | MediaProbeSourceStream, void> {
    let forced = false;
    if (mode === 'streams') {
      const udta = await first(trak, 'udta');
      if (udta?.children) for await (const box of scanMp4Boxes(source, { ...udta.children, ...work })) {
        if (box.type !== 'kind') continue;
        const payload = await read(box, 4 + mp4ForcedSubtitleRole.length);
        if (bytesEqual(payload.bytes.subarray(4), mp4ForcedSubtitleRole)) {
          forced = true;
          break;
        }
      }
    }
    const tkhd = await first(trak, 'tkhd'), header = await read(tkhd, withCodec ? 96 : 36);
    let matrix = movieMatrix;
    let id = index + 1, headerDuration = 0, width: number | undefined, height: number | undefined, enabled = true, rotation = 0;
    if ((tkhd?.payloadSize ?? 0) >= 24) {
      const version = header.readU8(); enabled = (header.readU24BE() & 1) !== 0; header.skip(version === 1 ? 16 : 8);
      id = header.readU32BE(); header.skip(4); headerDuration = version === 1 ? header.readU64BE() : header.readU32BE();
      if (withCodec) { header.skip(16); matrix = composeDisplayMatrices(Array.from({ length: 9 }, () => header.readI32BE()), movieMatrix); rotation = rotationFromMatrix(matrix); const w = Math.round(header.readFixed16_16()), h = Math.round(header.readFixed16_16()); if (w > 0) width = w; if (h > 0) height = h; }
    }
    const mdia = await first(trak, 'mdia'), mdhd = await first(mdia, 'mdhd'), media = await read(mdhd, 34);
    let timescale = movieTimescale, declaredDuration = 0, language = 'und';
    if ((mdhd?.payloadSize ?? 0) >= 20) {
      const version = media.readU8(); media.skip(3 + (version === 1 ? 16 : 8));
      timescale = media.readU32BE() || 1000; declaredDuration = version === 1 ? media.readU64BE() : media.readU32BE(); language = unpackIsoLanguage(media.readU16BE());
    }
    const hdlr = await first(mdia, 'hdlr'), handler = await read(hdlr, 12); handler.skip(8);
    const handlerType = (hdlr?.payloadSize ?? 0) >= 12 ? handler.readFourCC() : 'vide';
    const isChapterTrack = handlerType !== 'vide' && chapterTrackIds.has(id);
    const type: MediaTrackType = isChapterTrack ? 'data' : handlerType === 'vide' ? 'video' : handlerType === 'soun' ? 'audio' : ['sbtl', 'text', 'subp'].includes(handlerType) ? 'subtitle' : 'data';
    const stbl = await first(await first(mdia, 'minf'), 'stbl'), tables: Mp4SampleTables = {};
    if (stbl?.children) for await (const box of scanMp4Boxes(source, { ...stbl.children, ...work })) {
      if (['stts', 'ctts', 'stsc', 'stsz', 'stco', 'co64', 'stss'].includes(box.type)) { const name = box.type as keyof Mp4SampleTables; tables[name] ??= box; }
    }
    let codec: Mp4CodecMetadata | undefined;
    if (withCodec || type === 'audio' || type === 'video') {
      const stsd = await first(stbl, 'stsd');
      if (stsd) for await (const description of scanMp4CodecDescriptions(source, stsd, work)) { codec = description; break; }
    }
    if (isChapterTrack && codec) codec = { ...codec, codecName: 'bin_data' };
    let handlerName: MediaProbeText | undefined;
    if (mode === 'streams' && hdlr && hdlr.payloadSize > 24) {
      let offset = hdlr.payloadOffset + 24, length = hdlr.payloadSize - 24;
      // Only QuickTime names whose prefix matches the atom's remaining bytes are Pascal strings.
      if (isQuickTime && (await readMp4SampleRange(source, offset, 1, work))[0] === length - 1) { offset++; length--; }
      for (let used = 0; used < length;) {
        const bytes = await readMp4SampleRange(source, offset + used, Math.min(16384, length - used), work), nul = bytes.indexOf(0);
        budget.checkCpu();
        if (nul >= 0) { length = used + nul; break; } used += bytes.length;
      }
      const text = mp4SourceText(source, offset, length, work);
      for await (const chunk of text.chunks()) if (chunk) { handlerName = text; break; }
    }
    const sizeReader = await read(await first(stbl, 'stsz'), 12);
    sizeReader.skip(8);
    const declaredSampleCount = (tables.stsz?.payloadSize ?? 0) >= 12 ? sizeReader.readU32BE() : 0;
    // Sample descriptions contain pixel dimensions; tkhd contains display dimensions.
    const track = { index, id, type, declaredSampleCount, timescale, width: codec?.width || width, height: codec?.height || height, codec, enabled, rotation, matrix, language, handlerName, disposition: forced ? { forced: 1 } : undefined };
    let defaults: Mp4FragmentDefaults = { defaultSampleDescriptionIndex: 1, defaultSampleDuration: type === 'video' ? 3000 : 1024, defaultSampleSize: 0, defaultSampleFlags: 0 };
    if (mvex?.children) for await (const box of scanMp4Boxes(source, { ...mvex.children, ...work })) {
      if (box.type !== 'trex' || box.payloadSize < 24) continue;
      const row = await read(box, 24); row.skip(4); if (row.readU32BE() !== id) continue;
      defaults = { defaultSampleDescriptionIndex: row.readU32BE() || 1, defaultSampleDuration: row.readU32BE() || 1024, defaultSampleSize: row.readU32BE(), defaultSampleFlags: row.readU32BE() };
    }
    const syncSamples = await options.syncSamples?.(index), sampleOptions = { ...work, ...(syncSamples ? { syncSamples } : {}) };
    async function* samples(): AsyncGenerator<Mp4SampleSpan, void> {
      let state = { dts: 0, sampleCount: 0 };
      for await (const sample of scanMp4SampleTable(source, tables, sampleOptions)) {
        state = { dts: sample.dts + sample.duration, sampleCount: state.sampleCount + 1 }; yield sample;
      }
      let sidx: Mp4BoxSpan | undefined;
      if (fragmented) for await (const moof of scanMp4Boxes(source, work)) {
        if (moof.type === 'sidx' && moof.payloadSize >= 12) {
          const header = await read(moof, 8); header.skip(4);
          if (header.readU32BE() === id) sidx = moof;
        }
        if (moof.type !== 'moof' || !moof.children) continue;
        const clock = sidx ? await consumeMp4SampleSteps(source, mp4SegmentTimeSteps(sidx, moof.offset, timescale, work), work).next() : undefined;
        const sidxTime = clock?.done ? clock.value : undefined;
        for await (const traf of scanMp4Boxes(source, { ...moof.children, ...work })) {
          if (traf.type === 'traf' && traf.children) state = yield* scanMp4Fragment(source, traf.children, { ...work, type, trackId: id, moofOffset: moof.offset, defaults, state, useTfdt: options.useTfdt, sidxTime });
        }
      }
    }
    let duration = 0, mediaEnd = 0, count = 0, firstPts = 0, dtsShift = 0;
    let highestPts = -Infinity, reorderSpan = 0;
    let timecode: string | undefined;
    for await (const sample of samples()) {
      if (!count) {
        firstPts = sample.pts;
        if (mode === 'streams' && codec?.formatFourCC === 'tmcd' && sample.size >= 4) {
          timecode = decodeMp4Timecode(codec.extraData, await readMp4SampleRange(source, sample.offset, 4, work));
        }
      }
      count++; mediaEnd = Math.max(mediaEnd, sample.pts + sample.duration);
      dtsShift = Math.max(dtsShift, -sample.cts);
      duration = type === 'subtitle' ? mediaEnd : duration + sample.duration;
      if (mode === 'frames' && type === 'video') {
        highestPts = Math.max(highestPts, sample.pts);
        reorderSpan = Math.max(reorderSpan, highestPts - sample.pts);
      }
    }
    const elst = options.ignoreEditList ? undefined : await first(await first(trak, 'edts'), 'elst');
    async function* trackEdits() {
      if (!elst || elst.payloadSize < 8) return;
      const header = await read(elst, 8);
      const version = header.readU8(); header.skip(3);
      const entries = header.readU32BE(), width = version === 1 ? 20 : 12;
      for (let i = 0; i < entries && 8 + (i + 1) * width <= elst.payloadSize; i++) {
        budget.checkCpu();
        const row = new BinaryReader(await readMp4SampleRange(source, elst.payloadOffset + 8 + i * width, width, work));
        const segment = version === 1 ? row.readU64BE() : row.readU32BE();
        const mediaTime = version === 1 ? row.readI64BE() : row.readI32BE();
        yield { duration: fragmented && segment === 0 && mediaTime >= 0 ? Math.max(0, mediaEnd - mediaTime)
          : Math.round(segment * timescale / movieTimescale), mediaTime };
      }
    }
    let editInfo: { duration: number; start: number; mediaStart: number } | undefined;
    let editCount = 0, mediaEdits = 0;
    for await (const edit of trackEdits()) {
      editInfo ??= { duration: 0, start: 0, mediaStart: 0 };
      editInfo.duration += edit.duration; editCount++;
      if (edit.mediaTime >= 0) {
        if (!mediaEdits) editInfo.mediaStart = edit.mediaTime;
        mediaEdits++;
      } else if (!mediaEdits) editInfo.start += edit.duration;
    }
    // FFmpeg disables advanced indexing for empty fragmented sample tables.
    const advanced = options.advancedEditList !== false;
    // Raw pictures need no decoder preroll; even one edit selects a packet window.
    const replayEdits = advanced && (mediaEdits > 1 || mediaEdits === 1 && codec?.codecName === 'rawvideo')
      && !(fragmented && !declaredSampleCount);
    const mediaDuration = !fragmented && declaredDuration > 0 && duration > 0
      ? Math.min(declaredDuration, duration)
      : duration || declaredDuration || Math.round(headerDuration / Math.max(1, movieTimescale) * timescale);
    const trackDuration = (advanced ? editInfo?.duration : undefined) ?? mediaDuration;
    maxDuration = Math.max(maxDuration, trackDuration / Math.max(1, timescale)); budget.checkDuration(maxDuration);
    const timestampOffset = editInfo ? editInfo.start - editInfo.mediaStart : 0;
    const simpleAudioPadding = !advanced && editCount === (editInfo?.start ? 2 : 1) && codec?.codecName === 'aac';
    const startPts = advanced ? editInfo?.start ?? firstPts
      : simpleAudioPadding ? Math.max(0, firstPts + timestampOffset) : firstPts + timestampOffset;
    // MOV caps stream duration by the original media duration and the whole edit
    // list, including empty edits. Presentation length remains independent.
    const probeDuration = Math.max(0, advanced && editInfo
      ? Math.min(mediaDuration, trackDuration) : trackDuration);
    const presentationDuration = Math.max(0, Math.min(mediaDuration, trackDuration - (advanced ? editInfo?.start ?? 0 : 0)));
    const start = startPts / Math.max(1, timescale);
    formatStart = Math.min(formatStart, start);
    formatEnd = Math.max(formatEnd, start + presentationDuration / Math.max(1, timescale));
    if (mode === 'summary') return;
    const audioMediaStart = type === 'audio' && ['aac', 'amr_nb', 'amr_wb', 'opus'].includes(codec?.codecName ?? '')
      && (advanced || simpleAudioPadding) ? editInfo?.mediaStart : undefined;
    let firstPacket = true;
    let previousPts = -Infinity, hiddenFrames = 0;
    const stats: ProbeSampleStats = { totalBytes: 0, count: 0, ticks: 0, firstPts: startPts, hasReorderedSamples: false };
    const frameRate = mode === 'streams' && type === 'video' ? new Mp4FrameRate(timescale) : undefined;
    const packet = (sample: ProbeSample['sample']): ProbeSample => {
      if (mode === 'streams') {
        stats.count++; stats.totalBytes += sample.size; stats.ticks += sample.duration;
        stats.hasReorderedSamples ||= sample.pts < previousPts; previousPts = sample.pts;
      }
      return { sample, track, frameDts: sample.dts };
    };
    type EditedSample = Mp4SampleSpan & { discard?: boolean; skipTicks?: number };
    async function* editedSamples(): AsyncGenerator<EditedSample, void> {
      if (!replayEdits) { yield* samples(); return; }
      let timeline = 0, mediaIndex = 0, emitted = 0;
      let pending: EditedSample | undefined;
      for await (const edit of trackEdits()) {
        const start = timeline; timeline += edit.duration;
        if (edit.mediaTime < 0) continue;
        const firstAudioEdit = type === 'audio' && mediaIndex++ === 0;
        const search = type === 'audio' ? Math.max(0, edit.mediaTime - timescale) : edit.mediaTime;
        let seekIndex = 0, anchor: number | undefined, index = 0;
        // Two bounded table passes replace FFmpeg's resident index and preroll buffer.
        for await (const sample of samples()) {
          if (sample.isKeyframe && sample.pts <= search) seekIndex = index;
          if (anchor === undefined && (sample.pts >= edit.mediaTime || firstAudioEdit && sample.pts + sample.duration > edit.mediaTime))
            anchor = firstAudioEdit ? Math.max(sample.pts, edit.mediaTime) : sample.pts;
          index++;
        }
        const offset = start - (anchor ?? edit.mediaTime);
        index = 0;
        let foundEndKeyframe = false;
        for await (const sample of samples()) {
          if (index++ < seekIndex) continue;
          budget.checkSamples(++emitted);
          const partialAudio = firstAudioEdit && sample.pts < edit.mediaTime && sample.pts + sample.duration > edit.mediaTime;
          const row: EditedSample = { ...sample, pts: sample.pts + offset, dts: sample.dts + offset - dtsShift,
            discard: (sample.pts < edit.mediaTime && !partialAudio) || sample.pts >= edit.mediaTime + edit.duration,
            skipTicks: firstAudioEdit ? Math.max(0, edit.mediaTime - sample.pts) : 0 };
          if (pending) yield pending;
          pending = row;
          if (sample.pts + sample.duration >= edit.mediaTime + edit.duration && (sample.isKeyframe || type === 'audio')) {
            if (tables.ctts && type !== 'audio' && !foundEndKeyframe) foundEndKeyframe = true;
            else break;
          }
        }
      }
      if (pending) {
        // Packet duration ends at the demuxed stream boundary, not the edit's
        // presentation end. Keep sample/frame and codec duration rules separate.
        const packetDuration = mode === 'packets' && type === 'video';
        const end = packetDuration ? probeDuration : trackDuration;
        yield { ...pending, duration: tables.ctts && type !== 'audio' || packetDuration && end <= pending.dts
          ? pending.duration : Math.max(0, end - pending.dts) };
      }
    }
    async function* frameSamples(): AsyncGenerator<EditedSample, void> {
      // The first pass bounds how far any future PTS can fall behind the highest
      // PTS seen so far. Keep only that reorder window, never media payloads.
      const pending: EditedSample[] = [];
      let highest = -Infinity;
      try {
        for await (const sample of editedSamples()) {
          highest = Math.max(highest, sample.pts);
          // Descending order lets pop() emit the earliest sample; ties stay stable.
          const index = pending.findIndex(row => row.pts <= sample.pts);
          pending.splice(index < 0 ? pending.length : index, 0, sample);
          budget.allocateMemory(128);
          while (pending.length && pending[pending.length - 1]!.pts <= highest - reorderSpan) {
            const next = pending.pop()!;
            budget.releaseMemory(128);
            yield next;
          }
        }
        while (pending.length) {
          const next = pending.pop()!;
          budget.releaseMemory(128);
          yield next;
        }
      } finally {
        budget.releaseMemory(pending.length * 128);
      }
    }
    // Decoder output consumes packet DTS in decode order after the codec delay.
    // Flushed frames have no corresponding packet, even when their PTS is known.
    const depth = mode === 'frames' && type === 'video' ? (codec?.maxNumReorderFrames ?? 0) : 0;
    const decodeSamples = depth > 0 ? editedSamples() : undefined;
    if (frameRate) budget.allocateMemory(Mp4FrameRate.memoryBytes);
    try {
      for (let i = 0; i < Math.min(depth, count); i++) await decodeSamples!.next();
      for await (const rawSample of reorderSpan > 0 ? frameSamples() : editedSamples()) {
        if (mode === 'streams' && stats.count === 0 && codec?.h264PictureTiming && codec.fieldOrder !== 'progressive') {
          const timing = consumeMp4SampleSteps(source, h264FieldOrderSteps({
            payloadOffset: rawSample.offset, payloadSize: rawSample.size
          }, codec.h264PictureTiming), sampleOptions);
          const order = await timing.next();
          if (order.done && order.value) codec = { ...codec, fieldOrder: order.value };
        }
        // Map media time to the movie timeline, retaining negative decoder preroll.
        const sample = replayEdits ? { ...rawSample } : { ...rawSample, pts: rawSample.pts + timestampOffset, dts: rawSample.dts + timestampOffset - dtsShift };
        if (!advanced && !tables.ctts && rawSample.dts + rawSample.duration === duration)
          sample.duration = Math.max(0, trackDuration - sample.dts);
        if (!replayEdits && mode === 'packets' && !tables.ctts &&
          rawSample.dts + rawSample.duration === duration) {
          if (type === 'video' && probeDuration > sample.dts) sample.duration = probeDuration - sample.dts;
          // AAC's last index entry ends on the presentation clock. A nonpositive
          // span falls back to the codec frame size, not the trimmed stts entry.
          if (!fragmented && codec?.codecName === 'aac') sample.duration = probeDuration > sample.dts
            ? probeDuration - sample.dts : (codec.samplesPerFrame ?? 1024) * timescale / (codec.sampleRate ?? timescale);
        }
        const hiddenVideo = type === 'video' && (replayEdits ? rawSample.discard : advanced && editInfo !== undefined &&
          (sample.pts < startPts || sample.pts >= trackDuration));
        if (hiddenVideo) hiddenFrames++;
        // Audio packets wholly before the edit's media start only prime the decoder.
        if (replayEdits ? type === 'audio' && rawSample.discard : audioMediaStart !== undefined && rawSample.pts + rawSample.duration <= audioMediaStart) {
          hiddenFrames++;
          if (mode === 'frames') continue;
        }
        // Samples at the edit's end (including the terminal clear cue) are not packets.
        if (mode !== 'streams' && type === 'subtitle' && advanced && editInfo && sample.pts >= trackDuration) continue;
        const skipTicks = replayEdits ? rawSample.skipTicks ?? 0 : audioMediaStart === undefined ? 0 : Math.max(0, audioMediaStart - rawSample.pts);
        if (mode === 'frames' && skipTicks) {
          sample.pts += skipTicks;
          sample.dts += skipTicks;
          sample.duration -= skipTicks;
        }
        frameRate?.add(rawSample.dts, rawSample.duration);
        const row = packet(sample);
        if (mode === 'packets') row.discard = replayEdits ? rawSample.discard ?? false : advanced && audioMediaStart !== undefined && rawSample.pts + rawSample.duration <= audioMediaStart;
        if (mode === 'frames' || mode === 'packets' && firstPacket) {
          row.skipSamples = Math.round(skipTicks * (codec?.sampleRate ?? timescale) / timescale);
        }
        if (mode === 'frames' && codec?.codecName === 'opus') {
          row.nbSamples = opusPacketDuration(await readMp4SampleRange(source, rawSample.offset, Math.min(2, rawSample.size), work)) - (row.skipSamples ?? 0);
        }
        // The initial fragment packet is buffered before AAC decoder initialization.
        row.unknownPacketDuration = mode === 'packets' && firstPacket && fragmented &&
          declaredSampleCount === 0 && codec?.codecName === 'aac';
        firstPacket = false;
        if (decodeSamples) {
          const decoded = await decodeSamples.next();
          row.frameDts = decoded.done ? undefined : decoded.value.dts + (replayEdits ? 0 : timestampOffset - dtsShift);
        }
        // Advance decoder DTS even for preroll; only visible pictures are reported.
        if (mode === 'frames' && hiddenVideo) continue;
        if (mode === 'frames' && type === 'video' && codec?.codecName === 'h264') {
          const sei = consumeMp4SampleSteps(source, h264UnregisteredSeiSteps({
            payloadOffset: rawSample.offset, payloadSize: rawSample.size
          }, codec.nalLengthSize ?? 4, budget), sampleOptions);
          const result = await sei.next();
          if (result.done) row.sideData = result.value;
        }
        try {
          if (mode !== 'streams') yield row;
        } finally {
          budget.releaseMemory((row.sideData?.length ?? 0) * 64);
        }
      }
    } finally {
      if (frameRate) budget.releaseMemory(Mp4FrameRate.memoryBytes);
      await decodeSamples?.return();
    }
    if (mode === 'streams' && codec?.formatFourCC !== 'tmcd') {
      const reference = await first(await first(trak, 'tref'), 'tmcd');
      if (reference && reference.payloadSize >= 4) {
        timecode = await probeMp4TimecodeSource(source, moov!, (await read(reference, 4)).readU32BE(), work);
      }
    }
    if (mode === 'streams') yield {
      ...buildProbeStream({ ...track, duration: probeDuration, ...(timecode === undefined ? {} : { metadata: { timecode } }) }, codec, {
        ...stats,
        frameRate: frameRate?.rate(),
        initialPadding: audioMediaStart !== undefined && editInfo && count
          ? Math.max(0, Math.round((editInfo.mediaStart - firstPts) * (codec?.sampleRate ?? timescale) / timescale)) : 0
      }, index, 'mp4'),
      ...(hiddenFrames ? { nb_read_frames: String(stats.count - hiddenFrames) } : {})
    };
  }
  // Keep one pending packet and bounded table pages per track, never payloads
  // or a resident packet index. Other projections retain their per-track scan.
  const cursors: { scan: ReturnType<typeof scanTrack>; next?: ProbeSample }[] = [];
  let retainedBytes = 0;
  try {
    for await (const trak of scanMp4Boxes(source, { ...moov.children, ...work })) {
      if (trak.type !== 'trak') continue;
      const index = trackIndex++; budget.checkStreams(trackIndex);
      if (mode !== 'packets') { yield* scanTrack(trak, index); continue; }
      const cursor: (typeof cursors)[number] = { scan: scanTrack(trak, index) };
      cursors.push(cursor);
      // Account for the suspended track metadata, generator state and packet.
      retainedBytes += 2048; budget.allocateMemory(2048);
      const next = await cursor.scan.next();
      if (!next.done && 'sample' in next.value) cursor.next = next.value;
    }
    for (;;) {
      options.signal?.throwIfAborted();
      let selected: (typeof cursors)[number] | undefined, bestDts = Infinity;
      for (const cursor of cursors) {
        budget.checkCpu();
        if (!cursor.next) continue;
        const { sample, track } = cursor.next;
        const dts = Math.round(sample.dts * 1000000 / Math.max(1, track.timescale));
        // MOV demux prefers file position within one second of the best DTS;
        // larger clock gaps prefer the earlier DTS, even across timescales.
        if (!selected || (Math.abs(dts - bestDts) <= 1000000
          ? sample.offset < selected.next!.sample.offset : dts < bestDts)) {
          selected = cursor; bestDts = dts;
        }
      }
      if (!selected) break;
      yield selected.next!;
      const next = await selected.scan.next();
      delete selected.next;
      if (!next.done && 'sample' in next.value) selected.next = next.value;
    }
  } finally {
    try {
      for (const cursor of cursors) await cursor.scan.return();
    } finally { budget.releaseMemory(retainedBytes); }
  }
  if (mode === 'packets' || mode === 'frames') {
    const { coverArt } = await probeMp4MetadataSource(source, maxDuration, work);
    if (coverArt) {
      budget.checkStreams(trackIndex + 1);
      budget.checkSamples(1);
      if (mode === 'frames') budget.recordFrame(coverArt.width, coverArt.height);
      yield {
        sample: { pts: 0, dts: 0, duration: 0, size: coverArt.size, offset: coverArt.offset, isKeyframe: true },
        track: { index: trackIndex, type: 'video', timescale: 90000, width: coverArt.width, height: coverArt.height,
          codec: { codecName: coverArt.codecName, formatFourCC: '\0\0\0\0', pixFmt: coverArt.pixFmt } }
      };
    }
  }
  budget.checkDuration(maxDuration);
  return { duration: maxDuration, start: trackIndex ? formatStart : 0, presentationDuration: trackIndex ? Math.max(0, formatEnd - formatStart) : maxDuration, tracks: trackIndex };
}

export interface Mp4SourceProbeOptions extends Mp4PacketScanOptions {
  readonly exportXmp?: boolean | undefined;
  readonly filename?: string;
  readonly showPackets?: boolean;
  readonly showFrames?: boolean;
}

/** Bounded native metadata and replayable record sources. The caller owns input and indexes. */
export async function probeMp4Source(source: MediaProbeSource, options: Mp4SourceProbeOptions = {}): Promise<MediaProbeSourceRecords> {
  const work = { ...options, budget: options.budget ?? new MediaBudgetTracker(options.limits) };
  const scan = scanProbeRecords(source, work, 'summary'), summary = await scan.next();
  if (!summary.done) throw new Error('Unexpected MP4 summary row');
  const { duration, start, presentationDuration, tracks } = summary.value, metadata = await probeMp4MetadataSource(source, duration, work);
  const streamCount = tracks + (metadata.coverArt ? 1 : 0);
  work.budget.checkStreams(streamCount);
  async function* streams(): AsyncGenerator<MediaProbeSourceStream> {
    for await (const row of scanProbeRecords(source, work, 'streams')) if (!('sample' in row)) yield row;
    if (metadata.coverArt) {
      const { width, height, pixFmt, codecName, size } = metadata.coverArt;
      yield buildProbeStream({ id: tracks + 1, type: 'video', timescale: 90000,
        duration: Math.round(duration * 90000), width, height, language: 'und', enabled: true,
        disposition: { attached_pic: 1 } }, { codecName, formatFourCC: '\0\0\0\0', width, height, pixFmt },
        { totalBytes: size, count: 1, ticks: 0, firstPts: 0, hasReorderedSamples: false }, tracks, 'mp4');
    }
  }
  return { streams: { [Symbol.asyncIterator]: streams },
    format: { filename: options.filename ?? 'input.mp4', nb_streams: streamCount, nb_programs: 0, nb_stream_groups: 0,
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2', format_long_name: 'QuickTime / MOV', start_time: start.toFixed(6),
      duration: presentationDuration.toFixed(6), size: String(source.size), bit_rate: presentationDuration > 0 ? String(Math.trunc(source.size * 8 / presentationDuration)) : '0', probe_score: 100, tags: metadata.tags },
    chapters: metadata.chapters,
    packets: options.showPackets ? scanMp4Packets(source, work) : undefined,
    frames: options.showFrames ? scanMp4Frames(source, work) : undefined };
}
