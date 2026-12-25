import { RustAes } from "safe-bash-checksum-engine/aes";
import { vp9CodecString } from "../vp9.js";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { concatBytes, decodeUtf8, encodeUtf8, gcd, makeBox } from "../binary.js";
import { buildProbeResultFromDoc, concatMp4, muxMp4, parseMp4, parseMp4Boxes, serializeMp4 } from "../mp4.js";
import { isMkvSignature, parseMkv, serializeMkv } from "./mkv.js";
import { readVint } from "./ebml.js";
import { isMpegTsSignature, parseMpegTs } from "./mpegts.js";
import { isAdtsSignature, parseAacAdts } from "./adapters.js";
import { MediaBudgetTracker, type MediaDocument, type ParseMediaOptions, type SerializeMediaOptions } from "../types.js";

export interface StreamingByteRange {
  readonly offset: number;
  readonly length: number;
}

export interface StreamingSegment {
  readonly encryption?: { readonly uri: string; readonly iv: Uint8Array } | undefined;
  readonly uri: string;
  readonly initialization?: string | undefined;
  readonly byteRange?: StreamingByteRange | undefined;
  readonly initializationByteRange?: StreamingByteRange | undefined;
}
export interface StreamingManifest {
  readonly format: "hls" | "dash";
  /** Advertised media playlist for a single-variant HLS master. */
  readonly mediaPlaylist?: string;
  readonly durationSeconds: number;
  /** One sequence per representation; sequences are muxed, not concatenated together. */
  readonly sequences: readonly (readonly StreamingSegment[])[];
  /** DASH representation metadata for each sequence. */
  readonly sequenceTags?: readonly Readonly<Record<string, string>>[];
  /** DASH AdaptationSet language for each representation sequence. */
  readonly sequenceLanguages?: readonly (string | undefined)[];
}

function attribute(node: XmlElement, name: string): string | undefined {
  return node.attributes.find(a => a.localName === name)?.value;
}

function durationSeconds(value: string | undefined): number {
  if (!value) return 0;
  if (!value.startsWith("PT")) throw new Error(`Unsupported DASH duration: ${value}`);
  let start = 2;
  let seconds = 0;
  for (let i = 2; i < value.length; i++) {
    const unit = value[i];
    if (unit === "H" || unit === "M" || unit === "S") {
      const number = Number(value.slice(start, i));
      if (!Number.isFinite(number) || number < 0) throw new Error("Invalid DASH duration");
      seconds += number * (unit === "H" ? 3600 : unit === "M" ? 60 : 1);
      start = i + 1;
    }
  }
  if (start !== value.length || !Number.isFinite(seconds)) throw new Error("Invalid DASH duration");
  return seconds;
}

function templateUri(template: string, id: string, number: number, time: number, bandwidth: string): string {
  const parts = template.split("$");
  let result = parts[0]!;
  for (let i = 1; i < parts.length; i += 2) {
    if (i + 1 >= parts.length) throw new Error("Unterminated DASH template token");
    const token = parts[i]!;
    const [name, padding] = token.split("%");
    let value: string;
    if (name === "") value = "$";
    else if (name === "RepresentationID") value = id;
    else if (name === "Number") value = String(number);
    else if (name === "Time") value = String(time);
    else if (name === "Bandwidth") value = bandwidth;
    else throw new Error(`Unsupported DASH template token: ${name}`);
    if (padding) {
      const width = Number(padding.slice(0, -1));
      if (!padding.endsWith("d") || !Number.isInteger(width) || width < 1 || width > 32) throw new Error("Invalid DASH template padding");
      value = value.padStart(width, "0");
    }
    result += value + parts[i + 1]!;
  }
  return result;
}

function hlsAttributes(text: string): Map<string, string> {
  const result = new Map<string, string>();
  let pos = 0;
  while (pos < text.length) {
    const equals = text.indexOf("=", pos);
    if (equals < 0) break;
    const key = text.slice(pos, equals).trim();
    pos = equals + 1;
    const quoted = text[pos] === '"';
    if (quoted) pos++;
    let end = text.indexOf(quoted ? '"' : ",", pos);
    if (end < 0) end = text.length;
    result.set(key, text.slice(pos, end));
    pos = end + (quoted ? 2 : 1);
  }
  return result;
}

function hlsByteRange(value: string, implicitOffset: number | undefined): StreamingByteRange {
  const parts = value.split("@");
  if (parts.length > 2 || parts.some(part => !part || !Array.from(part).every(c => c >= "0" && c <= "9"))) {
    throw new Error("Invalid HLS byte range");
  }
  const length = Number(parts[0]);
  const offset = parts.length === 2 ? Number(parts[1]) : implicitOffset;
  if (!Number.isSafeInteger(length) || length <= 0 || offset === undefined ||
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + length)) {
    throw new Error("Invalid HLS byte range or missing preceding range for implicit offset");
  }
  return { offset, length };
}

/** Enumerates local resources without manufacturing media from playlist metadata. */
export function parseStreamingManifest(bytes: Uint8Array, format: "hls" | "dash", options: ParseMediaOptions = {}): StreamingManifest {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  const text = decodeUtf8(bytes);
  if (format === "hls") {
    if (!text.startsWith("#EXTM3U\n") && !text.startsWith("#EXTM3U\r\n")) {
      throw new Error("Invalid HLS header: expected #EXTM3U");
    }
    const segments: StreamingSegment[] = [];
    let duration = 0;
    let variant = false;
    let mediaPlaylist: string | undefined;
    let initialization: string | undefined;
    let initializationByteRange: StreamingByteRange | undefined;
    let pendingByteRange: string | undefined;
    let key: { uri: string; iv?: Uint8Array } | undefined;
    let mediaSequence = 0n;
    for (const raw of text.split("\n")) {
      budget.checkCpu();
      const line = raw.trim();
      if (line.startsWith("#EXTINF:")) duration += Number(line.slice(8).split(",")[0]);
      else if (line.startsWith("#EXT-X-MAP:")) {
        if (key) throw new Error("Encrypted HLS initialization is not supported");
        const attrs = hlsAttributes(line.slice(11));
        initializationByteRange = attrs.has("BYTERANGE") ? hlsByteRange(attrs.get("BYTERANGE")!, 0) : undefined;
        initialization = attrs.get("URI");
        if (!initialization) throw new Error("HLS EXT-X-MAP requires URI");
      } else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
        const value = line.slice(22);
        if (!value || !Array.from(value).every(c => c >= "0" && c <= "9") || value.length > 20) throw new Error("Invalid HLS media sequence");
        mediaSequence = BigInt(value);
        if (mediaSequence > 0xffffffffffffffffn) throw new Error("Invalid HLS media sequence");
      } else if (line.startsWith("#EXT-X-KEY:")) {
        const attrs = hlsAttributes(line.slice(11));
        if (attrs.get("METHOD") === "NONE") key = undefined;
        else {
          if (attrs.get("METHOD") !== "AES-128" || (attrs.has("KEYFORMAT") && attrs.get("KEYFORMAT") !== "identity")) throw new Error("Unsupported HLS encryption");
          const uri = attrs.get("URI");
          if (!uri) throw new Error("HLS AES-128 requires a key URI");
          key = { uri };
          if (attrs.has("IV")) {
            const value = attrs.get("IV")!;
            const hex = value.slice(2);
            if (!value.startsWith("0x") || !hex || hex.length > 32 || !Array.from(hex.toLowerCase()).every(c => "0123456789abcdef".includes(c))) throw new Error("Invalid HLS IV");
            const padded = hex.padStart(32, "0");
            key.iv = Uint8Array.from({ length: 16 }, (_, i) => Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16));
          }
        }
      } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
        if (pendingByteRange !== undefined) throw new Error("HLS byte range requires a segment URI");
        pendingByteRange = line.slice(17);
      } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
        if (variant || mediaPlaylist) throw new Error("Multiple HLS variants are not supported");
        variant = true;
      } else if (line && !line.startsWith("#")) {
        if (variant) {
          mediaPlaylist = line;
          variant = false;
          continue;
        }
        budget.checkConcatInputs(segments.length + 1);
        const previous = segments.at(-1);
        const implicitOffset = previous?.uri === line && previous.byteRange
          ? previous.byteRange.offset + previous.byteRange.length : undefined;
        const byteRange = pendingByteRange === undefined ? undefined : hlsByteRange(pendingByteRange, implicitOffset);
        let encryption: StreamingSegment["encryption"];
        if (key) {
          const iv = key.iv ?? new Uint8Array(16);
          if (!key.iv) new DataView(iv.buffer).setBigUint64(8, mediaSequence);
          encryption = { uri: key.uri, iv };
        }
        segments.push({ uri: line, initialization, byteRange, initializationByteRange, ...(encryption ? { encryption } : {}) });
        mediaSequence++;
        pendingByteRange = undefined;
      }
    }
    if (pendingByteRange !== undefined) throw new Error("HLS byte range requires a segment URI");
    if (variant) throw new Error("HLS variant requires a media playlist URI");
    if (mediaPlaylist) {
      if (segments.length) throw new Error("HLS cannot mix master and media playlists");
      if (!options.resolveResource) return { format, durationSeconds: 0, sequences: [], mediaPlaylist };
      const child = parseStreamingManifest(options.resolveResource(mediaPlaylist), "hls", { budget });
      if (child.mediaPlaylist) throw new Error("Nested HLS master playlists are not supported");
      const directory = mediaPlaylist.slice(0, mediaPlaylist.lastIndexOf("/") + 1);
      const relative = (uri: string) => uri.startsWith("/") || uri.includes(":") ? uri : directory + uri;
      return { ...child, sequences: child.sequences.map(sequence => sequence.map(segment => ({
        ...segment, uri: relative(segment.uri),
        ...(segment.encryption ? { encryption: { ...segment.encryption, uri: relative(segment.encryption.uri) } } : {}),
        initialization: segment.initialization === undefined ? undefined : relative(segment.initialization)
      }))) };
    }
    if (!segments.length || !Number.isFinite(duration)) throw new Error("Invalid or empty HLS media playlist");
    budget.checkDuration(duration);
    return { format, durationSeconds: duration, sequences: [segments] };
  }

  const mpd = parseXml(text);
  if (mpd.localName !== "MPD") throw new Error("Expected DASH MPD root");
  const duration = durationSeconds(attribute(mpd, "mediaPresentationDuration"));
  budget.checkDuration(duration);
  const periods = mpd.children.filter(n => n.localName === "Period");
  if (periods.length !== 1) throw new Error("DASH requires a single Period");
  const period = periods[0]!;
  const periodDuration = durationSeconds(attribute(period, "duration")) || duration;
  const sequences: StreamingSegment[][] = [];
  const sequenceTags: Record<string, string>[] = [];
  const sequenceLanguages: (string | undefined)[] = [];
  for (const adaptation of period.children.filter(n => n.localName === "AdaptationSet")) {
    for (const representation of adaptation.children.filter(n => n.localName === "Representation")) {
      budget.checkStreams(sequences.length + 1);
      const ancestors = [mpd, period, adaptation, representation];
      const base = ancestors.map(n => n.children.find(c => c.localName === "BaseURL")?.text.trim() ?? "").join("");
      const templates = ancestors.flatMap(n => n.children.filter(c => c.localName === "SegmentTemplate"));
      const lists = ancestors.flatMap(n => n.children.filter(c => c.localName === "SegmentList"));
      const sequence: StreamingSegment[] = [];
      if (lists.length) {
        const list = lists[lists.length - 1]!;
        const initialization = list.children.find(n => n.localName === "Initialization");
        if (initialization && attribute(initialization, "range")) throw new Error("DASH initialization byte ranges are not supported");
        const initUri = initialization && attribute(initialization, "sourceURL");
        for (const segment of list.children.filter(n => n.localName === "SegmentURL")) {
          budget.checkConcatInputs(sequence.length + 1);
          if (attribute(segment, "mediaRange")) throw new Error("DASH byte ranges are not supported");
          const uri = attribute(segment, "media");
          if (!uri) throw new Error("DASH SegmentURL requires media");
          sequence.push({ uri: base + uri, initialization: initUri ? base + initUri : undefined });
        }
      } else if (templates.length) {
        const attrs = new Map(templates.flatMap(n => n.attributes.map(a => [a.localName, a.value] as const)));
        const media = attrs.get("media");
        if (!media) throw new Error("DASH SegmentTemplate requires media");
        const timescale = Number(attrs.get("timescale") ?? 1);
        let number = Number(attrs.get("startNumber") ?? 1);
        if (!Number.isSafeInteger(timescale) || timescale <= 0 || !Number.isSafeInteger(number) || number < 0) throw new Error("Invalid DASH segment numbering or timescale");
        const id = attribute(representation, "id") ?? "0";
        const bandwidth = attribute(representation, "bandwidth") ?? "0";
        const init = attrs.get("initialization");
        const initialization = init ? base + templateUri(init, id, number, 0, bandwidth) : undefined;
        const add = (time: number) => {
          budget.checkCpu();
          budget.checkConcatInputs(sequence.length + 1);
          sequence.push({ uri: base + templateUri(media, id, number++, time, bandwidth), initialization });
        };
        const timeline = templates.flatMap(n => n.children.filter(c => c.localName === "SegmentTimeline")).at(-1);
        if (timeline) {
          let time = 0;
          const entries = timeline.children.filter(n => n.localName === "S");
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i]!;
            time = Number(attribute(entry, "t") ?? time);
            const d = Number(attribute(entry, "d"));
            let repeat = Number(attribute(entry, "r") ?? 0);
            if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(d) || d <= 0 || !Number.isSafeInteger(repeat) || repeat < -1) throw new Error("Invalid DASH SegmentTimeline");
            if (repeat === -1) {
              const next = entries[i + 1];
              const end = next ? Number(attribute(next, "t")) : periodDuration * timescale;
              if (!Number.isFinite(end) || end <= time) throw new Error("Unbounded DASH SegmentTimeline");
              repeat = Math.ceil((end - time) / d) - 1;
            }
            if (!Number.isSafeInteger(repeat) || !Number.isSafeInteger(number + repeat + 1)) throw new Error("Invalid DASH repeat count");
            budget.checkConcatInputs(sequence.length + repeat + 1);
            for (let r = 0; r <= repeat; r++, time += d) add(time);
          }
        } else {
          const d = Number(attrs.get("duration"));
          if (!(d > 0) || !Number.isFinite(d) || !(periodDuration > 0)) throw new Error("DASH requires a bounded segment duration or timeline");
          const count = Math.ceil(periodDuration * timescale / d);
          if (!Number.isSafeInteger(count) || !Number.isSafeInteger(number + count)) throw new Error("Invalid DASH segment count");
          budget.checkConcatInputs(count);
          for (let i = 0; i < count; i++) add(i * d);
        }
      } else if (base) {
        sequence.push({ uri: base });
      }
      if (!sequence.length) throw new Error("DASH representation has no segments");
      sequences.push(sequence);
      const id = attribute(representation, "id");
      const bandwidth = attribute(representation, "bandwidth");
      sequenceTags.push({
        ...(id === undefined ? {} : { id }),
        ...(bandwidth === undefined ? {} : { variant_bitrate: bandwidth })
      });
      sequenceLanguages.push(attribute(adaptation, "lang"));
    }
  }
  if (!sequences.length) throw new Error("DASH manifest has no representations");
  return { format, durationSeconds: periodDuration, sequences, sequenceLanguages, sequenceTags };
}

export function parseStreamingDocument(bytes: Uint8Array, format: "hls" | "dash", options: ParseMediaOptions = {}): MediaDocument {
  const manifest = parseStreamingManifest(bytes, format, options);
  const resolve = options.resolveResource;
  if (!resolve) throw new Error(`${format.toUpperCase()} parsing requires resolveResource for referenced segment files`);
  const read = (uri: string, range: StreamingByteRange | undefined): Uint8Array => {
    const data = resolve(uri);
    if (!range || data.length === 0) return data;
    if (range.offset + range.length > data.length) throw new Error(`HLS byte range exceeds resource: ${uri}`);
    return data.subarray(range.offset, range.offset + range.length);
  };
  const docs = manifest.sequences.map((sequence, index) => {
    // Parse transport streams and fMP4 sequences together so encoded timestamps
    // remain authoritative across segments (including audio encoder priming).
    const segments: MediaDocument[] = [];
    let fragments: Uint8Array[] = [];
    let currentInit: string | undefined;
    let currentInitRange: StreamingByteRange | undefined;
    const flush = () => {
      if (fragments.length) {
        const bytes = concatBytes(fragments);
        let document = isMpegTsSignature(bytes) ? parseMpegTs(bytes, options)
          : isMkvSignature(bytes) ? parseMkv(bytes, options) : parseMp4(bytes, options);
        const transportStream = document.containerFormat === "mpegts";
        if (transportStream || format === "dash" && currentInit && document.containerFormat === "mp4") {
          let end = 0;
          const ends = fragments.map(fragment => end += fragment.length);
          // Keep the shared timeline, but report positions in each segment's
          // demuxer input (including initialization bytes for DASH MP4).
          document = { ...document, tracks: document.tracks.map(track => ({
            ...track, samples: track.samples.map(sample => {
              if (sample.offset === undefined || !transportStream && sample.offset < ends[0]!) return sample;
              let low = transportStream ? 0 : 1, high = ends.length - 1;
              while (low < high) {
                const middle = Math.floor((low + high) / 2);
                if (sample.offset < ends[middle]!) high = middle;
                else low = middle + 1;
              }
              return { ...sample, offset: sample.offset - (ends[low - 1] ?? 0) + (transportStream ? 0 : ends[0]!) };
            })
          })) };
        }
        segments.push(document);
      }
      fragments = [];
    };
    for (const segment of sequence) {
      options.budget?.checkCpu();
      let data = read(segment.uri, segment.byteRange);
      if (data.length === 0) continue;
      if (segment.encryption) {
        const key = resolve(segment.encryption.uri);
        if (key.length !== 16) throw new Error("HLS AES-128 key must contain exactly 16 bytes");
        const aes = new RustAes(key);
        try { data = aes.decryptCbc(data, segment.encryption.iv); }
        finally { aes.destroy(); }
      }
      if (segment.initialization) {
        if (currentInit !== segment.initialization ||
            currentInitRange?.offset !== segment.initializationByteRange?.offset ||
            currentInitRange?.length !== segment.initializationByteRange?.length) {
          flush();
          currentInit = segment.initialization;
          currentInitRange = segment.initializationByteRange;
          fragments.push(read(currentInit, currentInitRange));
        }
        fragments.push(data);
      } else {
        const transportStream = isMpegTsSignature(data);
        if (currentInit !== undefined || !transportStream) flush();
        currentInit = undefined;
        currentInitRange = undefined;
        if (transportStream) fragments.push(data);
        else segments.push(isAdtsSignature(data) ? parseAacAdts(data) : parseMp4(data, options));
      }
    }
    flush();
    const document = concatMp4(segments, { ...options, alignTrackDurations: false });
    const tags = manifest.sequenceTags?.[index];
    const language = manifest.sequenceLanguages?.[index];
    return tags || language
      ? { ...document, tracks: document.tracks.map(track => ({
        ...track,
        ...(tags ? { metadata: { ...track.metadata, ...tags } } : {}),
        ...(language ? { language } : {})
      })) }
      : document;
  });
  const movieTimescale = docs[0]!.timescale;
  const document = docs.length === 1 ? docs[0]! : muxMp4(docs.map(doc => ({
    ...doc,
    tracks: doc.tracks.map(track => ({ ...track, editList: track.editList?.map(edit => ({
      ...edit, segmentDuration: Math.round(edit.segmentDuration * movieTimescale / doc.timescale)
    })) }))
  })), options);
  const duration = manifest.durationSeconds || document.durationSeconds;
  return { ...document, containerFormat: format, durationSeconds: duration, duration: Math.round(duration * document.timescale) };
}

/** Produces static output plus ordered resource/manifest publications for live output. */
export function serializeDashDocument(doc: MediaDocument, options: SerializeMediaOptions = {}): {
  manifest: Uint8Array;
  resources: ReadonlyMap<string, Uint8Array>;
  publications(): Generator<{ manifest: Uint8Array; resources: ReadonlyMap<string, Uint8Array> }>;
} {
  const streaming = options.streaming || options.lowLatency;
  const writePrft = (options.writePrft ?? options.lowLatency) && streaming && !!options.utcTimingUrl;
  const targetLatency = options.targetLatency ?? 0;
  if (!Number.isFinite(targetLatency) || targetLatency < 0 || targetLatency > 9_223_372_036_854.775) throw new Error("Invalid DASH target_latency");
  const producerTimes: string[] = [];
  const referenceId = doc.tracks.findIndex(track => track.samples.length > 0);
  const profiles = (options.mpdProfile ?? "dash").split("+");
  if (profiles.some(profile => profile !== "dash" && profile !== "dvb_dash")) {
    throw new Error("Invalid DASH mpd_profile");
  }
  const profileUrns = [
    ...(profiles.includes("dash") ? ["urn:mpeg:dash:profile:isoff-live:2011"] : []),
    ...(profiles.includes("dvb_dash") ? ["urn:dvb:dash:profile:dvb-dash:2014"] : [])
  ].join(",");
  const adaptations = options.adaptationSets
    ? options.adaptationSets.trim().split(" ").filter(Boolean).map(value => {
      const fields = value.split(",");
      const id = fields.shift()?.split("=");
      const streams = fields.shift()?.split("=");
      if (id?.[0] !== "id" || !id[1] || id.length !== 2 ||
          !Array.from(id[1]).every(c => c >= "0" && c <= "9") ||
          !Number.isSafeInteger(Number(id[1])) || streams?.[0] !== "streams" || streams.length !== 2) {
        throw new Error("Invalid DASH adaptation_sets mapping");
      }
      const indices = [streams[1]!, ...fields].flatMap(selector => {
        if (selector === "a" || selector === "v") {
          return doc.tracks.flatMap((track, index) => track.type === (selector === "a" ? "audio" : "video") ? [index] : []);
        }
        if (!selector || !Array.from(selector).every(c => c >= "0" && c <= "9") ||
            !Number.isSafeInteger(Number(selector)) || Number(selector) >= doc.tracks.length) {
          throw new Error("Invalid DASH adaptation_sets stream");
        }
        return [Number(selector)];
      });
      return { id: Number(id[1]), indices };
    })
    : doc.tracks.map((_, index) => ({ id: index, indices: [index] }));
  const assigned = new Set<number>();
  const ids = new Set<number>();
  for (const adaptation of adaptations) {
    if (ids.has(adaptation.id) || adaptation.indices.length === 0) throw new Error("Invalid DASH adaptation_sets mapping");
    ids.add(adaptation.id);
    for (const index of adaptation.indices) {
      if (assigned.has(index) || doc.tracks[index]!.type !== doc.tracks[adaptation.indices[0]!]!.type) {
        throw new Error("Invalid DASH adaptation_sets stream assignment");
      }
      assigned.add(index);
    }
  }
  if (assigned.size !== doc.tracks.length) throw new Error("DASH adaptation_sets must assign every stream");
  const publicationTracks: {
    initialization: [string, Uint8Array];
    segments: { resource: [string, Uint8Array]; end: number }[];
    render: (count: number) => string[];
  }[] = [];
  const adaptationAttributes: string[] = [];
  const independentSegments: boolean[] = [];
  const minPlaybackRate = options.minPlaybackRate ?? 1;
  const maxPlaybackRate = options.maxPlaybackRate ?? 1;
  for (const rate of [minPlaybackRate, maxPlaybackRate]) {
    if (!Number.isFinite(rate) || rate < 0.5 || rate > 1.5) throw new Error("Invalid DASH playback rate");
  }
  const playbackRate = minPlaybackRate <= maxPlaybackRate && (minPlaybackRate !== 1 || maxPlaybackRate !== 1)
    ? `<PlaybackRate min="${minPlaybackRate.toFixed(2)}" max="${maxPlaybackRate.toFixed(2)}"/>`
    : "";
  const utcTiming = options.utcTimingUrl
    ? `<UTCTiming schemeIdUri="urn:mpeg:dash:utc:http-xsdate:2014" value="${options.utcTimingUrl.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"/>`
    : "";
  const windowSize = options.windowSize ?? 0;
  if (!Number.isInteger(windowSize) || windowSize < 0 || windowSize > 2_147_483_647) throw new Error("Invalid DASH window size");
  const segmentDuration = options.segmentDuration ?? 5;
  if (!Number.isFinite(segmentDuration) || segmentDuration < 0) throw new Error("Invalid DASH segment duration");
  const fragmentDuration = options.fragmentType === "duration" ? options.fragmentDuration ?? 0 : 0;
  if (!Number.isFinite(fragmentDuration) || fragmentDuration < 0) throw new Error("Invalid DASH fragment duration");
  if (fragmentDuration > segmentDuration * 1_000_000) throw new Error("Fragment duration is longer than DASH segment duration");
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  const resources = new Map<string, Uint8Array>();
  const streams = buildProbeResultFromDoc(doc, 0).streams;
  const hlsStreams: { codec: string; bandwidth: number }[] = [];
  let totalBytes = 0;
  const hasVideo = doc.tracks.some(track => track.type === "video");
  let maxGopDuration = 0;
  let bufferDuration = 0;
  let lastSegmentEnd = -Infinity;
  for (let index = 0; index < doc.tracks.length; index++) {
    const track = doc.tracks[index]!;
    if (track.type !== "video" && track.type !== "audio") throw new Error("DASH output supports video and audio tracks");
    const codecName = track.codecDescriptions[0]?.codecName;
    const webm = options.segmentType === "webm" ||
      (options.segmentType !== "mp4" && codecName === "vp9");
    if (webm && !["vp8", "vp9", "av1", "vorbis", "opus"].includes(codecName ?? "")) {
      throw new Error(`WebM DASH does not support codec ${codecName}`);
    }
    const extension = webm ? "webm" : "m4s";
    const initName = (options.initSegmentName ?? "init-stream$RepresentationID$.$ext$").replaceAll("$ext$", extension);
    const mediaName = (options.mediaSegmentName ?? "chunk-stream$RepresentationID$-$Number%05d$.$ext$").replaceAll("$ext$", extension);
    const singleFileName = (options.singleFileName ?? "stream$RepresentationID$.$ext$").replaceAll("$ext$", webm ? "webm" : "mp4");
    const [initAttribute, mediaAttribute] = [initName, mediaName].map(name =>
      name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
    if (options.lowLatency) {
      let duration = 0;
      for (const [sampleIndex, sample] of track.samples.entries()) {
        if (sampleIndex > 0 && sample.isKeyframe) {
          maxGopDuration = Math.max(maxGopDuration, duration / track.timescale);
          break;
        }
        duration += sample.duration;
      }
    }
    const starts = [0];
    const origin = track.samples[0]?.dts ?? 0;
    // Audio edits skip encoder priming on the presentation timeline, not in the fragments.
    const mediaStart = track.type === "audio" ? Math.max(0, track.editList?.[0]?.mediaTime ?? 0) : 0;
    for (let i = 1; i < track.samples.length; i++) {
      const sample = track.samples[i]!;
      if ((track.type === "audio" || sample.isKeyframe) &&
          sample.dts - origin >= starts.length * segmentDuration * track.timescale) starts.push(i);
    }
    independentSegments[index] = track.codecDescriptions.length === 1 &&
      track.codecDescriptions.some(description => description.codecName === "h264" || description.codecName === "aac") &&
      starts.every(start => track.samples[start]?.isKeyframe);
    const firstSegment = windowSize ? Math.max(0, starts.length - windowSize) : 0;
    let trackBytes = 0;
    let initialization = new Uint8Array();
    const segments: { time: number; duration: number; bytes: Uint8Array }[] = [];
    let sequence = 0;
    for (let segment = 0; segment < starts.length; segment++) {
      const samples = track.samples.slice(starts[segment], starts[segment + 1]);
      const fragments: Uint8Array[] = [];
      const everyFrame = streaming || options.fragmentType === "every_frame";
      let mediaBytes = 0;
      if (webm) {
        const bytes = serializeMkv({ ...doc, tracks: [{ ...track, samples }] }, { ...options, webm: true });
        // Keep one EBML header and an open-ended Segment, followed by media-only Clusters.
        let offset = 0;
        let segmentSizeOffset = 0;
        let segmentSizeLength = 0;
        while (offset < bytes.length) {
          budget.checkCpu();
          const id = readVint(bytes, offset, false)!;
          const size = readVint(bytes, offset + id.length, true)!;
          if (id.value === 0x1f43b675) break;
          if (id.value === 0x18538067) {
            segmentSizeOffset = offset + id.length;
            segmentSizeLength = size.length;
            offset += id.length + size.length;
          } else offset += id.length + size.length + size.value;
        }
        if (segment === 0) {
          initialization = bytes.slice(0, offset);
          initialization.fill(0xff, segmentSizeOffset, segmentSizeOffset + segmentSizeLength);
          initialization[segmentSizeOffset] = 2 ** (9 - segmentSizeLength) - 1;
          trackBytes += initialization.length;
          totalBytes += initialization.length;
        }
        fragments.push(bytes.subarray(offset));
      } else for (let start = 0, end = 0; start < Math.max(1, samples.length); start = end) {
        end = everyFrame || fragmentDuration > 0 ? start + 1 : Math.max(1, samples.length);
        if (!everyFrame && fragmentDuration > 0) {
          while (end < samples.length) {
            budget.checkCpu();
            if (Math.round((samples[end]!.dts - samples[start]!.dts) * 1_000_000 / track.timescale) >= fragmentDuration) break;
            end++;
          }
        }
        const bytes = serializeMp4({ ...doc, tracks: [{ ...track, samples: samples.slice(start, end) }] }, { ...options, budget, fragmented: true, fragmentDuration: undefined, segmentIndex: fragmentDuration > 0 && !streaming ? "fragment" : undefined, skipTrailer: true });
        const boxes = parseMp4Boxes(bytes, 0, 0, budget);
        const moof = boxes.find(b => b.type === "moof");
        if (!moof) throw new Error("DASH output requires fragmented MP4 samples");
        const offset = boxes.find(b => b.type === "sidx")?.offset ?? moof.offset;
        if (segment === 0 && start === 0) {
          initialization = bytes.slice(0, offset);
          trackBytes += offset;
          totalBytes += offset;
        }
        const fragment = bytes.slice(offset);
        // mfhd is the first moof child; sequence numbers increase per representation.
        new DataView(fragment.buffer, fragment.byteOffset, fragment.byteLength).setUint32(moof.offset - offset + 20, ++sequence);
        if (writePrft && samples[start]) {
          // ISO/IEC 14496-12 version 1: NTP wall clock and presentation time.
          const payload = new Uint8Array(24);
          const view = new DataView(payload.buffer);
          view.setUint32(0, 0x01000018);
          view.setUint32(4, track.id);
          const now = Date.now();
          producerTimes[index] ??= new Date(now).toISOString();
          view.setUint32(8, Math.floor(now / 1000) + 2_208_988_800);
          view.setUint32(12, Math.floor((now % 1000) * 2 ** 32 / 1000));
          view.setBigUint64(16, BigInt(samples[start]!.pts));
          const prft = makeBox("prft", payload);
          mediaBytes += prft.length;
          fragments.push(prft);
        }
        mediaBytes += fragment.length;
        budget.checkOutputBytes(totalBytes + mediaBytes);
        fragments.push(fragment);
      }
      let media = concatBytes(fragments);
      if (!streaming && !webm && fragmentDuration === 0) {
        // Version 1 sidx: one reference to all fragments in this media segment.
        const indexBytes = new Uint8Array(52);
        const view = new DataView(indexBytes.buffer);
        view.setUint32(0, indexBytes.length);
        indexBytes.set(encodeUtf8("sidx"), 4);
        view.setUint8(8, 1);
        view.setUint32(12, track.id);
        view.setUint32(16, track.timescale);
        view.setBigUint64(20, BigInt(samples.reduce((earliest, sample) => Math.min(earliest, Math.max(0, sample.pts)), Math.max(0, samples[0]?.pts ?? 0))));
        view.setUint16(38, 1);
        view.setUint32(40, media.length);
        const last = samples.at(-1);
        view.setUint32(44, last ? last.dts + last.duration - samples[0]!.dts : track.duration);
        view.setUint32(48, samples[0]?.isKeyframe ? 0x90000000 : 0);
        media = concatBytes([indexBytes, media]);
      }
      if (!options.singleFile && !webm) media = concatBytes([makeBox("styp", encodeUtf8("msdh\0\0\0\0msdhmsix")), media]);
      trackBytes += media.length;
      totalBytes += media.length;
      budget.checkOutputBytes(totalBytes);
      const time = Math.max(0, (samples[0]?.dts ?? 0) - mediaStart);
      const last = samples.at(-1);
      const duration = last ? Math.max(0, last.dts + last.duration - mediaStart) - time : track.duration;
      if (index === 0 && segment === 0) bufferDuration = duration / track.timescale;
      // Keep the last completed video (or audio-only) segment duration when
      // flushing a shorter final segment, matching FFmpeg's buffer signaling.
      if (segment + 1 < starts.length && (!hasVideo || track.type === "video")) {
        const end = Math.max(0, track.samples[starts[segment + 1]!]!.dts - mediaStart) / track.timescale;
        if (end >= lastSegmentEnd) {
          lastSegmentEnd = end;
          bufferDuration = end - time / track.timescale;
        }
      }
      segments.push({ time, duration, bytes: media });
    }
    const bandwidth = String(Number(streams[index]?.bit_rate) > 0 ? streams[index]!.bit_rate : Math.max(1, Math.ceil(trackBytes * 8 / Math.max(doc.durationSeconds, 0.001))));
    const initializationUri = templateUri(initName, String(index), 0, 0, bandwidth);
    const mediaUris = segments.map((media, segment) => templateUri(mediaName, String(index), segment + 1, media.time, bandwidth));
    const singleFileUri = templateUri(singleFileName, String(index), 0, 0, bandwidth);
    const ranges: string[] = [];
    let offset = initialization.length;
    const singleFile = options.singleFile ? concatBytes([initialization, ...segments.map(s => s.bytes)]) : undefined;
    const publicationSegments = segments.map((segment, number) => {
      const start = offset;
      offset += segment.bytes.length;
      if (singleFile) {
        const indexSize = webm || streaming ? 0 : new DataView(segment.bytes.buffer, segment.bytes.byteOffset, segment.bytes.byteLength).getUint32(0);
        ranges.push(`<SegmentURL mediaRange="${start}-${offset - 1}"${indexSize ? ` indexRange="${start}-${start + indexSize - 1}"` : ""}/>`);
      }
      return {
        resource: [singleFile ? singleFileUri : mediaUris[number]!, singleFile ? singleFile.subarray(0, offset) : segment.bytes] as [string, Uint8Array],
        end: (segment.time + segment.duration) / track.timescale
      };
    });
    if (singleFile) resources.set(singleFileUri, singleFile);
    else {
      resources.set(initializationUri, initialization);
      for (const [segment, media] of segments.entries()) resources.set(mediaUris[segment]!, media.bytes);
    }
    const description = track.codecDescriptions[0];
    let codec = description?.formatFourCC ?? "";
    if (description?.avcC) {
      const avc = description.avcC;
      codec = `avc1.${[avc.profileIdc, avc.profileCompatibility, avc.levelIdc].map(v => v.toString(16).padStart(2, "0")).join("")}`;
    } else if (description?.codecName === "aac") codec = `mp4a.40.${description.esds?.audioObjectType ?? 2}`;
    else if (description?.codecName === "vp9") codec = vp9CodecString(track);
    hlsStreams.push({ codec, bandwidth: Number(bandwidth) });
    if (options.hlsPlaylist) {
      const uri = options.singleFile
        ? templateUri(singleFileName, String(index), 0, 0, bandwidth)
        : initializationUri;
      const playlist = [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        `#EXT-X-TARGETDURATION:${Math.ceil(segments.slice(firstSegment).reduce((max, segment) => Math.max(max, segment.duration / track.timescale), 0))}`,
        `#EXT-X-MEDIA-SEQUENCE:${firstSegment + 1}`,
        `#EXT-X-MAP:URI="${uri}"${options.singleFile ? `,BYTERANGE="${initialization.length}@0"` : ""}`
      ];
      let offset = initialization.length;
      for (const [number, segment] of segments.entries()) {
        if (number >= firstSegment) {
          playlist.push(`#EXTINF:${(segment.duration / track.timescale).toFixed(6)},`);
          if (options.singleFile) playlist.push(`#EXT-X-BYTERANGE:${segment.bytes.length}@${offset}`);
          playlist.push(options.singleFile ? uri : mediaUris[number]!);
        }
        offset += segment.bytes.length;
      }
      playlist.push("#EXT-X-ENDLIST", "");
      const bytes = encodeUtf8(playlist.join("\n"));
      totalBytes += bytes.length;
      budget.checkOutputBytes(totalBytes);
      resources.set(`media_${index}.m3u8`, bytes);
    }
    let videoAttributes = "";
    let sampleAspectRatio = "";
    if (track.type === "video") {
      const ticks = track.samples.reduce((sum, sample) => sum + sample.duration, 0);
      const frames = track.samples.length * track.timescale;
      if (ticks > 0 && frames > 0) {
        const divisor = gcd(frames, ticks);
        videoAttributes += ` frameRate="${frames / divisor}/${ticks / divisor}"`;
      }
      const sarWidth = description?.sarWidth || 1;
      const sarHeight = description?.sarHeight || 1;
      const sarDivisor = gcd(sarWidth, sarHeight);
      sampleAspectRatio = ` sar="${sarWidth / sarDivisor}:${sarHeight / sarDivisor}"`;
      if (track.width && track.height) {
        const width = track.width * sarWidth;
        const height = track.height * sarHeight;
        const divisor = gcd(width, height);
        videoAttributes += ` par="${width / divisor}:${height / divisor}"`;
      }
    }
    const dimensions = track.type === "video" ? ` width="${track.width}" height="${track.height}"${sampleAspectRatio}` : ` audioSamplingRate="${description?.sampleRate ?? track.timescale}"`;
    const language = track.language && track.language !== "und"
      ? ` lang="${track.language.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"` : "";
    adaptationAttributes[index] = `contentType="${track.type}" segmentAlignment="true"${language}${videoAttributes}`;
    publicationTracks.push({
      initialization: [singleFile ? singleFileUri : initializationUri, initialization],
      segments: publicationSegments,
      render(count) {
        const firstSegment = windowSize ? Math.max(0, count - windowSize) : 0;
        const timeline: { time: number; duration: number; repeat: number }[] = [];
        for (let number = firstSegment; number < count; number++) {
          const { time, duration } = segments[number]!;
          const previous = timeline.at(-1);
          if (previous && previous.duration === duration && previous.time + previous.duration * (previous.repeat + 1) === time) previous.repeat++;
          else timeline.push({ time, duration, repeat: 0 });
        }
        const segmentTimeline = `<SegmentTimeline>${timeline.map(s => `<S t="${s.time}" d="${s.duration}"${s.repeat ? ` r="${s.repeat}"` : ""}/>`).join("")}</SegmentTimeline>`;
        const singleFileList = `<BaseURL>${singleFileUri.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</BaseURL><SegmentList timescale="${track.timescale}"><Initialization range="0-${initialization.length - 1}"/>${segmentTimeline}${ranges.slice(firstSegment, count).join("")}</SegmentList>`;
        return [
          `<Representation id="${index}" mimeType="${track.type}/${webm ? "webm" : "mp4"}" codecs="${codec}" bandwidth="${bandwidth}"${dimensions}>`,
          ...(track.type === "audio" && description?.channels ? [
            `<AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="${description.channels}"/>`
          ] : []),
          options.singleFile ? singleFileList : options.useTemplate === false
            ? `<SegmentList timescale="${track.timescale}"><Initialization sourceURL="${initializationUri.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"/>${segmentTimeline}${mediaUris.slice(firstSegment, count).map(uri => `<SegmentURL media="${uri.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"/>`).join("")}</SegmentList>`
            : options.useTimeline === false
              ? `<SegmentTemplate timescale="1000000" duration="${Math.round(segmentDuration * 1_000_000)}" initialization="${initAttribute}" media="${mediaAttribute}" startNumber="1"/>`
              : `<SegmentTemplate timescale="${track.timescale}" initialization="${initAttribute}" media="${mediaAttribute}" startNumber="${firstSegment + 1}">${segmentTimeline}</SegmentTemplate>`,
          '</Representation>'
        ];
      }
    });
  }
  for (const adaptation of adaptations) {
    if (adaptation.indices.every(index => independentSegments[index])) {
      adaptationAttributes[adaptation.indices[0]!] += ' startWithSAP="1" bitstreamSwitching="true"';
    }
  }
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" maxSegmentDuration="PT${segmentDuration.toFixed(6)}S" mediaPresentationDuration="PT${doc.durationSeconds.toFixed(6)}S" minBufferTime="PT${(maxGopDuration || 2 * bufferDuration).toFixed(6)}S" profiles="${profileUrns}">`,
    ...(doc.metadata.title ? [`<ProgramInformation><Title>${doc.metadata.title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</Title></ProgramInformation>`] : []),
    ...(playbackRate ? [`<ServiceDescription id="0">${playbackRate}</ServiceDescription>`] : []),
    '<Period id="0" start="PT0S">'
  ];
  const manifestHeader = lines.slice();
  const adaptationHeaders = new Map<number, string>();
  for (const adaptation of adaptations) {
    let dimensions = "";
    if (doc.tracks[adaptation.indices[0]!]!.type === "video") {
      let maxWidth = 0;
      let maxHeight = 0;
      for (const index of adaptation.indices) {
        maxWidth = Math.max(maxWidth, doc.tracks[index]!.width ?? 0);
        maxHeight = Math.max(maxHeight, doc.tracks[index]!.height ?? 0);
      }
      dimensions = ` maxWidth="${maxWidth}" maxHeight="${maxHeight}"`;
    }
    adaptationHeaders.set(adaptation.id, `<AdaptationSet id="${adaptation.id}" ${adaptationAttributes[adaptation.indices[0]!]}${dimensions}>`);
    lines.push(adaptationHeaders.get(adaptation.id)!);
    for (const index of adaptation.indices) lines.push(...publicationTracks[index]!.render(publicationTracks[index]!.segments.length));
    lines.push('</AdaptationSet>');
  }
  const periodEnd = lines.length;
  if (options.hlsPlaylist) {
    const master = ["#EXTM3U", "#EXT-X-VERSION:7"];
    const audio = doc.tracks.flatMap((track, index) => track.type === "audio" ? [index] : []);
    const video = doc.tracks.flatMap((track, index) => track.type === "video" ? [index] : []);
    for (const index of audio) {
      const language = doc.tracks[index]!.language;
      master.push(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_A1",NAME="audio_${index}",DEFAULT=${index === audio[0] ? "YES" : "NO"},AUTOSELECT=YES${language && language !== "und" ? `,LANGUAGE="${language}"` : ""},URI="media_${index}.m3u8"`);
    }
    for (const index of video.length ? video : audio) {
      const stream = hlsStreams[index]!;
      const audioStreams = video.length ? audio.map(index => hlsStreams[index]!) : [];
      const codecs = [...new Set([stream.codec, ...audioStreams.map(stream => stream.codec)])].join(",");
      const bandwidth = stream.bandwidth + Math.max(0, ...audioStreams.map(stream => stream.bandwidth));
      const track = doc.tracks[index]!;
      master.push(`#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},CODECS="${codecs}"${track.type === "video" ? `,RESOLUTION=${track.width}x${track.height}` : ""}${audioStreams.length ? ',AUDIO="group_A1"' : ""}`, `media_${index}.m3u8`);
    }
    const bytes = encodeUtf8([...master, ""].join("\n"));
    totalBytes += bytes.length;
    resources.set("master.m3u8", bytes);
  }
  lines.push(`</Period>${utcTiming}</MPD>`, '');
  const manifest = encodeUtf8(lines.join("\n"));
  budget.checkOutputBytes(totalBytes + manifest.length);
  return {
    manifest,
    resources,
    *publications() {
      const availabilityStartTime = new Date().toISOString();
      const counts = publicationTracks.map(() => 0);
      let pending = new Map(publicationTracks.map(track => track.initialization));
      while (true) {
        budget.checkCpu();
        const end = Math.min(...publicationTracks.map((track, index) => track.segments[counts[index]!]?.end ?? Infinity));
        if (end === Infinity) break;
        for (const [index, track] of publicationTracks.entries()) {
          while (counts[index]! < track.segments.length && track.segments[counts[index]!]!.end <= end) {
            const [uri, bytes] = track.segments[counts[index]!]!.resource;
            pending.set(uri, bytes);
            counts[index]!++;
          }
        }
        if (publicationTracks.every((track, index) => counts[index] === track.segments.length)) break;
        const live = [
          manifestHeader[0],
          manifestHeader[1]!.replace('type="static"', `type="dynamic" minimumUpdatePeriod="PT${segmentDuration}S" suggestedPresentationDelay="PT${segmentDuration}S" availabilityStartTime="${availabilityStartTime}" publishTime="${new Date().toISOString()}"`)
            .replace(` mediaPresentationDuration="PT${doc.durationSeconds.toFixed(6)}S"`, ""),
          ...manifestHeader.slice(2, -1).filter(line => !line.startsWith("<ServiceDescription")),
          `<ServiceDescription id="0">${writePrft && targetLatency && referenceId >= 0 ? `<Latency target="${Math.trunc(targetLatency * 1000)}"${doc.tracks.length > 1 ? ` referenceId="${referenceId}"` : ""}/>` : ""}${playbackRate}</ServiceDescription>`,
          manifestHeader.at(-1)!
        ];
        for (const adaptation of adaptations) {
          live.push(adaptationHeaders.get(adaptation.id)!);
          for (const index of adaptation.indices) {
            const representation = publicationTracks[index]!.render(counts[index]!);
            live.push(representation[0]!,
              ...(producerTimes[index] ? [`<ProducerReferenceTime id="${index}" inband="true" type="captured" wallClockTime="${producerTimes[index]}" presentationTime="${doc.tracks[index]!.samples[0]!.pts}">${utcTiming}</ProducerReferenceTime>`] : []),
              ...representation.slice(1));
          }
          live.push('</AdaptationSet>');
        }
        live.push(...lines.slice(periodEnd));
        const bytes = encodeUtf8(live.join("\n"));
        budget.checkOutputBytes(totalBytes + bytes.length);
        yield { manifest: bytes, resources: pending };
        pending = new Map();
      }
      if (options.hlsPlaylist) {
        for (const [uri, bytes] of resources) if (uri.endsWith(".m3u8")) pending.set(uri, bytes);
      }
      yield { manifest, resources: pending };
    }
  };
}
