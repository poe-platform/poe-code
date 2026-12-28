import type { ProbeResult as MediaProbeResult, ProbeRecords as MediaProbeRecords, ProbeSourceRecords as MediaProbeSourceRecords, ProbeStream as MediaProbeStream, ProbeSourceStream as MediaProbeSourceStream } from "./probe-types.js";
import { formatProbeSections, includesEntries, parseEntryFilter, parseEntrySelections, probeSections } from "./sections.js";
import { applyBitexact } from "./bitexact.js";
import { parseProbeLogOptions } from "./loglevel.js";
import { wavInputSummary } from "./wav-input-summary.js";
import { programVersion, pixelFormats } from "./reports.js";
import { formatIntrospectionOutput } from "./introspection.js";
export { audioGraphFilterNames } from "./filters.js";
export { ffmpegColors } from "./colors.js";
export { formatIntrospectionOutput, streamDispositionNames } from "./introspection.js";
import { isFsError } from "@poe-code/safe-fs/contracts";
import { readFuseFileStream, openFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { StringValidation, stringValidationOption } from "./string-validation.js";
import { parseStreamOrdinal } from "./stream-ordinal.js";
import { parseMaxSize } from "./max-size.js";
import { parseWebvttKind, webvttDisposition } from "./webvtt-kind.js";
import { parseWriterOptions } from "./writer-options.js";
import { parseWriterBoolean } from "./writer-boolean.js";
import { probeConcat } from "./concat.js";
export { parseConcatManifest, parseHlsDuration } from "./concat.js";
import { imagePathMetadata, imageSequenceFilename, probeImageSequence } from "./image-sequence.js";
import { imageGlobPaths } from "./image-glob.js";
import { applyImageFrameRate } from "./image-framerate.js";
import { probeImagePipe } from "./image-pipe.js";
import { probeRawVideo } from "./rawvideo.js";
import { probeLavfi } from "./lavfi.js";
import { probeIrcamHeader } from "./ircam-header.js";
import { probeGifLoops } from "./gif-loop.js";
import { probeAuHeader } from "./au-header.js";
import { probeAmrHeader } from "./amr-header.js";
import { optionalFields, parseOptionalFields } from "./optional-fields.js";
import { packetHashAlgorithm, packetHash, packetSourceHash } from "./packet-hash.js";
import { packetHexRows, packetSourceData } from "./packet-data.js";
import { interleaveProbeRecords } from "./interleave-records.js";
import { parseReadIntervals, readPacketIntervals } from "./read-intervals.js";
import { flatKey, formatProbeText, probeTextEquals, textChunks, xmlSection, iniSection, sexagesimalRow, prefixRow, isProbeText, probeJsonSteps, type ProbeOutputPart } from './probe-text.js';
import { PagedStorage, IntegerTable } from "@poe-code/safe-fs/storage";
import { probeStoredOgg } from "./ogg-probe.js";
import { probeOggOpusRecords } from "./ogg-records.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { FlacTags } from "./flac-tags.js";
import { canProbeFlacAudio } from "./flac-audio.js";
import { probeAiffFields } from "./aiff-fields.js";
import { SourceAudioTags } from "./source-tags.js";
import { parseMaxAlloc, resolveFfprobeLimits } from "./options.js";
import { formatTaggedAudio, formatTaggedRows, type TaggedAudioRow, type StoredAudioTags } from "./tag-format.js";
import { writeProbeOutput } from "./probe-output.js";
import { openProbeStream, sniffMediaStream, withStagedProbeSource } from "./stream-input.js";
import { isNetworkInput, resolveInputPath, resolvePath } from "./input-path.js";
export { resolvePath } from "./input-path.js";
import { isStdin, probe as probeAudio, parseArguments as parseAudioArguments, formatAudioProbe, mp3FormatTags, mp3HeaderBitrate } from "./probe.js";
import { parseAudio, id3HeaderSize, probeId3Source, flacFormatTags, probeWavSource, probeFlacSource, probeMp3Source, type AudioAst } from "@poe-code/audio-ast";
import { commandRuntimeIdentity, getCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts/command";
import { readBytes, writeBytes } from "safe-bash-contracts/io";
import { probeNistSphereMetadata, parseMp4Boxes, wavPacketFrames, probeMp4Source, scanMp4Frames, scanMp4Packets, allMediaAsts, probeOggFlacSource, probeOggStreamMetadata, createMediaAstRegistry, encodeUtf8, parseStreamingManifest, MediaBudgetTracker, MediaLimitExceededError,
  type MediaAstPlugin, type MediaProbeSource, type MediaFeatureOptions, type MediaProbeText, type MediaResourceLimits } from "@poe-code/mp4-ast";

export interface MediaCommandsOptions {
  /**
   * Pluggable AST engines that determine which container formats, extensions,
   * demuxers, muxers, and codecs are supported by `ffmpeg` and `ffprobe`.
   * Defaults to `allMediaAsts()` when omitted.
   */
  readonly asts?: readonly MediaAstPlugin[] | undefined;
  /**
   * Consumer-defined resource limits.
   * No limits are imposed by default (`undefined`).
   * Pass `cloudflareWorkerLimits()` for Cloudflare Worker environments.
   */
  readonly limits?: MediaResourceLimits | undefined;
  /**
   * Opt-in / opt-out toggles for heavy capabilities.
   */
  readonly features?: MediaFeatureOptions | undefined;
  /**
   * Optional callback invoked after each command execution with memory & frame telemetry.
   */
  readonly onMetrics?: (stats: {
    currentMemoryBytes: number;
    peakMemoryBytes: number;
    decodedFrames: number;
    elapsedMs: number;
  }) => void | undefined;
  readonly replace?: boolean | undefined;
}

export { isStdin } from "./probe.js";

export function rethrowRuntimeError(context: CommandContext, error: unknown): void {
  context.signal.throwIfAborted();
  if (error instanceof Error && (error.name === "BudgetExceededError" || error.name === "AbortError")) throw error;
  if (typeof error === "object" && error !== null && "code" in error && error.code === "EPIPE") throw error;
}

/** Returned buffers remain charged until the consumer calls dispose(). */
export function createInputReader(context: CommandContext, budget: MediaBudgetTracker) {
  let total = 0;
  const account = (bytes: Uint8Array, validate = true) => {
    context.signal.throwIfAborted();
    total += bytes.byteLength;
    if (validate) { context.inputBudget?.check(total); budget.checkInputBytes(total); }
  };
  const readFile = async (path: string): Promise<Uint8Array> => {
    if (isNetworkInput(path)) return readStdinAll(context, budget, account, await openProbeStream(context, path));
    const input = resolveInputPath(context.cwd, path);
    return readStdinAll(context, budget, account, readFuseFileStream(context.fs, input.path, {
      ...input, signal: context.signal, chunkSize: 256 * 1024,
      ...(budget.limits.maxInputBytes === undefined ? {} : { maxBytes: Math.max(0, budget.limits.maxInputBytes - total) })
    }));
  };
  const read = async (path: string, source?: AsyncIterable<Uint8Array>, admitted = false): Promise<Uint8Array> => {
    if (source || isStdin(path)) return readStdinAll(context, budget, bytes => account(bytes, !admitted), source);
    if (path.startsWith("data:")) return readStdinAll(context, budget, account, readDataInput(path));
    const concat = path.startsWith("concat:");
    if (!concat && !path.startsWith("concatf:")) return readFile(path);
    let list = "";
    if (!concat) {
      const bytes = await readFile(path.slice(8));
      try { list = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).split("\0", 1)[0]!; }
      finally { budget.releaseMemory(bytes.length); }
    }
    const paths: string[] = [];
    if (concat) for (let cursor = 7; cursor < path.length;) {
      budget.checkCpu();
      context.signal.throwIfAborted();
      if (path[cursor] === "|") { cursor++; continue; }
      budget.checkConcatInputs(paths.length + 1);
      const delimiter = path.indexOf("|", cursor);
      const end = delimiter < 0 ? path.length : delimiter;
      paths.push(path.slice(cursor, end));
      cursor = end + 1;
    }
    for (let cursor = 0; cursor < list.length;) {
      budget.checkCpu();
      context.signal.throwIfAborted();
      // concatf uses av_get_token with CR/LF delimiters, including quoting and escapes.
      while (cursor < list.length && " \t\r\n".includes(list[cursor]!)) cursor++;
      if (cursor === list.length) break;
      budget.checkConcatInputs(paths.length + 1);
      let name = "", protectedEnd = 0;
      while (cursor < list.length && !"\r\n".includes(list[cursor]!)) {
        const char = list[cursor++]!;
        if (char === "\\" && cursor < list.length) {
          name += list[cursor++]!;
          protectedEnd = name.length;
        } else if (char === "'") {
          while (cursor < list.length && list[cursor] !== "'") name += list[cursor++]!;
          if (cursor < list.length) { cursor++; protectedEnd = name.length; }
        } else name += char;
      }
      while (name.length > protectedEnd && " \t\r\n".includes(name.at(-1)!)) name = name.slice(0, -1);
      paths.push(name);
    }
    budget.checkConcatInputs(paths.length);
    if (!paths.length) throw new Error(concat ? "concat: no files" : "concatf: no files");
    const parts: Uint8Array[] = [];
    let size = 0, reserved = 0;
    try {
      for (const name of paths) {
        budget.checkCpu();
        context.signal.throwIfAborted();
        // Like native concatf, relative entries use the process cwd, not the list directory.
        const bytes = await readFile(name);
        reserved += bytes.length;
        parts.push(bytes);
        size += bytes.length;
      }
      reserved += size;
      budget.allocateMemory(size);
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.length; }
      reserved -= size; // Transfer the result's charge to the reader's consumer.
      return bytes;
    } finally { parts.length = 0; budget.releaseMemory(reserved); }
  };
  let retainedBytes = 0;
  const reader = async (path: string, source?: AsyncIterable<Uint8Array>, admitted = false) => {
    const bytes = await read(path, source, admitted);
    retainedBytes += bytes.length;
    return bytes;
  };
  reader.dispose = () => {
    budget.releaseMemory(retainedBytes);
    retainedBytes = 0;
  };
  return reader;
}

/** Decode inline media in bounded chunks through the ordinary input budget. */
async function* readDataInput(path: string): AsyncIterable<Uint8Array> {
  const comma = path.indexOf(",");
  if (comma < 0 || !path.slice(5, comma).endsWith(";base64")) {
    throw new Error("Inline media input requires data:TYPE;base64,DATA");
  }
  for (let offset = comma + 1; offset < path.length; offset += 16384) {
    const decoded = atob(path.slice(offset, offset + 16384));
    yield Uint8Array.from(decoded, character => character.charCodeAt(0));
  }
}

export async function loadManifestResources(
  plugin: MediaAstPlugin,
  bytes: Uint8Array,
  filename: string,
  cwd: string,
  readInput: (path: string) => Promise<Uint8Array>,
  budget: MediaBudgetTracker,
  allowedExtensions = "3gp,aac,avi,ac3,eac3,flac,mkv,m3u8,m4a,m4s,m4v,mpg,mov,mp2,mp3,mp4,mpeg,mpegts,ogg,ogv,oga,ts,vob,vtt,wav,webvtt,cmfv,cmfa,ec3,fmp4"
): Promise<((uri: string) => Uint8Array) | undefined> {
  if (plugin.id !== "hls" && plugin.id !== "dash") return undefined;
  let manifest = parseStreamingManifest(bytes, plugin.id, { budget });
  const path = resolvePath(cwd, filename);
  const directory = path.slice(0, path.lastIndexOf("/")) || "/";
  let remoteBase = isNetworkInput(filename) ? filename : undefined;
  const resourcePath = (uri: string): string => {
    if (remoteBase) {
      const resource = new URL(uri, remoteBase);
      if (!isNetworkInput(resource.href)) throw new Error("Remote media requires HTTP(S) resources");
      return resource.href;
    }
    if (isNetworkInput(uri)) return uri;
    if (uri.includes(":") && !uri.startsWith("file:")) throw new Error("Unsupported streaming media resource protocol");
    return resolvePath(directory, uri);
  };
  const resources = new Map<string, Uint8Array>();
  if (manifest.mediaPlaylist) {
    const uri = manifest.mediaPlaylist;
    const child = await readInput(resourcePath(uri));
    resources.set(uri, child);
    if (isNetworkInput(uri) || remoteBase && uri.startsWith("//")) remoteBase = resourcePath(uri);
    manifest = parseStreamingManifest(bytes, plugin.id, { budget, resolveResource: () => child });
  }
  for (const sequence of manifest.sequences) {
    for (const segment of sequence) {
      for (const uri of [segment.encryption?.uri, segment.initialization, segment.uri]) {
        if (uri === undefined || resources.has(uri)) continue;
        const target = resourcePath(uri);
        if (plugin.id === "hls" && allowedExtensions !== "ALL") {
          const pathname = isNetworkInput(target) ? new URL(target).pathname : uri;
          const name = pathname.slice(pathname.lastIndexOf("/") + 1);
          const dot = name.lastIndexOf(".");
          const extension = dot < 0 ? undefined : name.slice(dot + 1).toLowerCase();
          if (extension === undefined || !allowedExtensions.toLowerCase().split(",").includes(extension)) {
            if (uri === segment.initialization || uri === segment.encryption?.uri) throw new Error(`HLS resource has a disallowed extension: ${uri}`);
            resources.set(uri, new Uint8Array());
            continue;
          }
        }
        try {
          resources.set(uri, await readInput(target));
        } catch (error) {
          if (!segment.initialization || uri === segment.initialization || uri === segment.encryption?.uri ||
              typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") throw error;
          // An absent media fragment contributes no bytes. Keep the init
          // and surviving fragments together so their tfdt timestamps retain gaps.
          resources.set(uri, new Uint8Array());
        }
      }
    }
  }
  return uri => {
    const data = resources.get(uri);
    if (!data) throw new Error(`Missing streaming resource: ${uri}`);
    return data;
  };
}

async function readStdinAll(context: CommandContext, budget: MediaBudgetTracker, account: (bytes: Uint8Array) => void, source = context.stdin): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0, reserved = 0;
  try {
    for await (const chunk of readBytes(source, context.signal)) {
      account(chunk);
      // allocateMemory records the attempted charge even when admission throws.
      reserved += chunk.byteLength;
      budget.allocateMemory(chunk.byteLength);
      chunks.push(new Uint8Array(chunk));
      total += chunk.byteLength;
    }
    context.signal.throwIfAborted();
    reserved += total;
    budget.allocateMemory(total);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const chunk of chunks) {
      out.set(chunk, pos);
      pos += chunk.byteLength;
    }
    reserved -= total; // The returned buffer stays charged until its consumer finishes.
    return out;
  } finally { chunks.length = 0; budget.releaseMemory(reserved); }
}


type AudioProbeReady = (audio: Awaited<ReturnType<typeof probeWavSource>> & { nodes?: AudioAst["nodes"] }, size: number, tags: StoredAudioTags) => void;

type AudioProbeInput = { bytes: Uint8Array; args: readonly string[] } | { audio: Omit<AudioAst, "data" | "nodes" | "pictures"> & { nodes?: AudioAst["nodes"] }; size: number; args: readonly string[] };

export type FfprobeFormatOptions = {
    printFormat: string;
    webvttKind?: number | undefined;
    explicitFormat?: string | undefined;
    findStreamInfo?: boolean;
    bitexact?: boolean;
    printFilename?: string | undefined;
    sexagesimal?: boolean;
    prefix?: boolean;
    byteBinaryPrefix?: boolean;
    showOptionalFields?: "auto" | "always" | "never";
    showFormat: boolean;
    showStreams: boolean;
    showData?: boolean;
    showPrivateData?: boolean;
    unit?: boolean;
    showDataHash?: ReturnType<typeof packetHashAlgorithm> | undefined;
    showPackets: boolean;
    showFrames: boolean;
    showChapters: boolean;
    showPrograms: boolean;
    showProgramVersion?: boolean;
    showLibraryVersions?: boolean;
    showPixelFormats?: boolean;
    showStreamGroups?: boolean;
    showLog?: number;
    selectStreams?: string | undefined;
    showEntries?: string | readonly string[] | undefined;
    countFrames?: boolean | undefined;
    countPackets?: boolean | undefined;
    maxSize?: number | undefined;
  };

/** Explicit buffering convenience for synchronous callers. */
export function formatFfprobeResult(probe: MediaProbeResult, opts: FfprobeFormatOptions, audioInput?: AudioProbeInput): string {
  return Array.from(formatFfprobeResultChunks(probe, opts, audioInput)).join("");
}

/** Output selection may omit format metadata entirely, as in a packet-only scan. */
type ProbeSourceRows = Omit<MediaProbeSourceRecords, "format"> & { readonly error?: { code: number; string: string }; readonly packetSource?: MediaProbeSource; readonly format?: MediaProbeSourceRecords["format"] };
type SyncProbeRows = Omit<MediaProbeRecords, "streams" | "chapters" | "format"> & {
  readonly format?: MediaProbeRecords["format"];
  readonly streams: Iterable<MediaProbeStream>;
  readonly chapters: Iterable<MediaProbeResult["chapters"][number]>;
};
type StreamTextMatch = { text: MediaProbeText; equals: string; matches: boolean };
type FormatPart = ProbeOutputPart | StreamTextMatch | { tags: Record<string, string | MediaProbeText> };
type FormatStep = FormatPart | {
  rows: Iterable<unknown> | AsyncIterable<unknown>;
  render: (row: unknown, index: number) => Iterable<FormatPart>;
};

function parseStreamId(value: string): number | undefined {
  const unsigned = value[0] === "+" || value[0] === "-" ? value.slice(1) : value;
  const id = parseStreamOrdinal(unsigned);
  if (id === undefined || !Number.isSafeInteger(id)) return undefined;
  return value[0] === "-" ? -id : id;
}

function createStreamSelector(selectStreams: string | undefined, programs: ProbeSourceRows["programs"]) {
  let spec = selectStreams ?? "";
  const types: string[] = [];
  let excludePictures = false;
  let programIndices: Set<number> | undefined;
  while (spec) {
    if (spec.startsWith("p:")) {
      const [, id, ...suffix] = spec.split(":");
      const members = programs?.filter(program => program.program_id === parseStreamOrdinal(id!.startsWith("+") ? id!.slice(1) : id!))
        .flatMap(program => program.streams.map(stream => stream.index)) ?? [];
      programIndices = new Set(members.filter(index => !programIndices || programIndices.has(index)));
      spec = suffix.join(":");
    } else if (["v", "V", "a", "s", "d", "t"].includes(spec.split(":")[0]!)) {
      if (spec[0] === "V") excludePictures = true;
      types.push(spec[0] === "v" || spec[0] === "V" ? "video" : spec[0] === "a" ? "audio" : spec[0] === "s" ? "subtitle" : spec[0] === "d" ? "data" : "attachment");
      spec = spec.slice(2);
    } else break;
  }
  const streamId = spec.startsWith("i:") ? parseStreamId(spec.slice(2))
    : spec.startsWith("#") ? parseStreamId(spec.slice(1)) : undefined;
  let typeOrdinal = 0;
  return (stream: MediaProbeSourceStream): boolean | StreamTextMatch => {
    if (types.some(type => stream.codec_type !== type)) return false;
    if (excludePictures && (stream.disposition?.attached_pic || stream.disposition?.timed_thumbnails)) return false;
    if (programIndices && !programIndices.has(stream.index)) return false;
    if (spec) {
      if (spec === "u") {
        if (!stream.codec_name || stream.codec_name === "unknown") return false;
        if (stream.codec_type === "audio" && (!(Number(stream.sample_rate) > 0) || !stream.channels
          || !stream.sample_fmt || stream.sample_fmt === "unknown")) return false;
        if (stream.codec_type === "video" && (!stream.width || !stream.height
          || !stream.pix_fmt || stream.pix_fmt === "unknown")) return false;
      }
      // An omitted display ID still has ffprobe's default stream ID of zero.
      if (streamId !== undefined && Number(stream.id ?? 0) !== streamId) return false;
      if (spec.startsWith("m:")) {
        const [key, ...value] = spec.slice(2).split(":");
        const tag = Object.entries(stream.tags ?? {}).find(([name]) => name.toLowerCase() === key!.toLowerCase());
        if (!tag) return false;
        if (value.length > 0) {
          const expected = value.join(":");
          return typeof tag[1] === "string" ? tag[1] === expected : { text: tag[1], equals: expected, matches: false };
        }
      }
      const ordinal = parseStreamOrdinal(spec);
      if (ordinal !== undefined) {
        const index = types.length > 0 || programIndices ? typeOrdinal++ : stream.index;
        if (index !== ordinal) return false;
      }
    }
    return true;
  };
}

function formatQualifiedAudio(probe: ProbeSourceRows, opts: FfprobeFormatOptions, audioInput?: AudioProbeInput): string | undefined {
  // AIFF/AU codec names and endianness belong to the native container probe.
  if (probe.format?.format_name === "aiff" || probe.format?.format_name === "au") return undefined;
  // Stream side data belongs to the media schema.
  if (Array.isArray(probe.streams) && probe.streams.some(stream => stream.side_data_list?.length)) return undefined;
  // MP4 track tags belong to the media probe, not the audio container metadata.
  if (probe.format?.format_name.split(",").includes("mp4")) return undefined;
  // Broadcast WAV fields are supplied by the media reader, not the audio schema.
  if (probe.format?.format_name === "wav" && probe.format.tags?.time_reference !== undefined) return undefined;
  // Both execution paths retain qualified audio schemas while media-only options
  // and mixed streams use the general media formatter.
  if (audioInput && !opts.showPackets && !opts.showFrames && !opts.showChapters && !opts.showPrograms && !opts.countFrames && !opts.countPackets &&
      Array.isArray(probe.streams) && probe.streams.length > 0 && probe.streams.every(stream => stream.codec_type === "audio")) {
    let formatted: string | undefined;
    const args = opts.bitexact === undefined ? audioInput.args : [...audioInput.args, opts.bitexact ? "-bitexact" : "-nobitexact"];
    try { formatted = "bytes" in audioInput ? probeAudio(audioInput.bytes, args) : formatAudioProbe({ ...audioInput.audio, nodes: audioInput.audio.nodes ?? [] }, audioInput.size, parseAudioArguments(args)); } catch { /* Other containers and extended options use the media formatter. */ }
    return formatted;
  }
}

function mp3Metadata<T extends ProbeSourceRows>(probe: T, audioInput?: AudioProbeInput): T {
  if (probe.format?.format_name !== "mp3" || !audioInput || !("bytes" in audioInput) || !Array.isArray(probe.streams)) return probe;
  try {
    const audio = parseAudio(audioInput.bytes);
    const { streams } = audio;
    const tags = mp3FormatTags(audio, parseProbeArguments(audioInput.args).inputTarget ?? "");
    const replayGain = Object.keys(tags).some(key => ["replaygain_track_gain", "replaygain_album_gain"].includes(key.toLowerCase()));
    return { ...probe, streams: probe.streams.map(stream => ({ ...stream,
      ...(stream.codec_name === "mp3" && streams[0]?.tags ? { tags: { ...stream.tags, ...streams[0].tags } } : {}),
      ...(replayGain ? { side_data_list: [...stream.side_data_list ?? [], { side_data_type: "Replay Gain" }] } : {}) })),
      format: { ...probe.format, tags } };
  } catch { /* Preserve the general-media fallback for malformed audio. */ }
  return probe;
}

export function* formatFfprobeResultChunks(probe: SyncProbeRows, opts: FfprobeFormatOptions, audioInput?: AudioProbeInput): Generator<string> {
  const validation = parseWriterOptions(opts.printFormat).format === "xml" ? new StringValidation(opts.printFormat) : undefined;
  function replaceXmlTags(tags: Record<string, string | MediaProbeText>) {
    if (!validation) return;
    const entries = Object.entries(tags);
    for (const key of Object.keys(tags)) delete tags[key];
    for (const [key, value] of entries) Object.defineProperty(tags, validation.replace(key), {
      value: typeof value === "string" ? validation.replace(value) : value,
      enumerable: true, configurable: true, writable: true
    });
  }
  if (opts.findStreamInfo === false) audioInput = undefined;
  probe = mp3Metadata(probe, audioInput);
  const audio = formatQualifiedAudio(probe, opts, audioInput);
  if (audio !== undefined) { yield audio; return; }
  if (audioInput && "bytes" in audioInput && probe.format?.format_name === "flac") {
    try {
      probe = { ...probe, format: { ...probe.format, tags: flacFormatTags(parseAudio(audioInput.bytes).nodes) } };
    } catch { /* Preserve the general-media fallback for extended options or malformed audio. */ }
  }
  for (const step of formatProbeSteps(probe, opts)) {
    if (typeof step === "string") { yield step; continue; }
    if ("tags" in step) { replaceXmlTags(step.tags); continue; }
    if ("text" in step) throw new TypeError("Source text requires asynchronous formatting");
    let index = 0;
    for (const row of step.rows as Iterable<unknown>) for (const part of step.render(row, index++)) {
      if (typeof part !== "string" && "tags" in part) { replaceXmlTags(part.tags); continue; }
      if (typeof part !== "string") throw new TypeError("Source text requires asynchronous formatting");
      yield part;
    }
  }
}

/** Consume one-shot caller-backed records with backpressure and iterator cleanup. */
export async function* formatFfprobeSourceChunks(probe: ProbeSourceRows, opts: FfprobeFormatOptions, audioInput?: AudioProbeInput, signal?: AbortSignal, validation = new StringValidation(opts.printFormat), budget?: MediaBudgetTracker): AsyncGenerator<string> {
  signal?.throwIfAborted();
  budget?.checkCpu();
  if (opts.findStreamInfo === false) audioInput = undefined;
  probe = mp3Metadata(probe, audioInput);
  const audio = formatQualifiedAudio(probe, opts, audioInput);
  if (audio !== undefined) { yield audio; return; }
  if (audioInput && "bytes" in audioInput && probe.format?.format_name === "flac") {
    try {
      probe = { ...probe, format: { ...probe.format, tags: flacFormatTags(parseAudio(audioInput.bytes).nodes) } };
    } catch { /* Preserve the general-media fallback for extended options or malformed audio. */ }
  }
  const validateTags = async (tags: Record<string, string | MediaProbeText>) => {
    const entries = Object.entries(tags);
    for (const key of Object.keys(tags)) delete tags[key];
    for (const [key, value] of entries) {
      budget?.checkCpu();
      const text = () => textChunks(isProbeText(value) ? value : { kind: "text", *chunks() { yield value; } }, signal);
      const name = () => textChunks({ kind: "text", *chunks() { yield key; } }, signal);
      if (!await validation.accepts(name, text)) continue;
      Object.defineProperty(tags, validation.replace(key), {
        value: { kind: "text", chunks: () => validation.text(text) }, enumerable: true, configurable: true, writable: true
      });
    }
  };
  for (const step of formatProbeSteps(probe, opts)) {
    signal?.throwIfAborted();
    budget?.checkCpu();
    if (typeof step === "string") { yield step; continue; }
    if ("tags" in step) { await validateTags(step.tags); continue; }
    if ("equals" in step) { step.matches = await probeTextEquals(step.text, step.equals, signal, budget); continue; }
    if ("text" in step) { yield* formatProbeText(step, signal, budget); continue; }
    const iterator = Symbol.asyncIterator in step.rows ? step.rows[Symbol.asyncIterator]() : step.rows[Symbol.iterator]();
    let index = 0, ended = false, failed = false;
    try {
      for (;;) {
        signal?.throwIfAborted();
        budget?.checkCpu();
        const next = await iterator.next();
        signal?.throwIfAborted();
        budget?.checkCpu();
        if (next.done) { ended = true; break; }
        for (const part of step.render(next.value, index++)) {
          budget?.checkCpu();
          if (typeof part === "string") yield part;
          else if ("tags" in part) await validateTags(part.tags);
          else if ("equals" in part) part.matches = await probeTextEquals(part.text, part.equals, signal, budget);
          else yield* formatProbeText(part, signal, budget);
        }
        if (index % 256 === 0) await yieldTurn(signal);
      }
    } catch (error) { failed = true; throw error; }
    finally {
      if (!ended) {
        if (failed) { try { await iterator.return?.(); } catch { /* Preserve the primary failure. */ } }
        else await iterator.return?.();
      }
    }
  }
}

function* formatProbeSteps(probe: ProbeSourceRows, opts: FfprobeFormatOptions): Generator<FormatStep> {
  const entryFilter = parseEntryFilter(opts.showEntries);
  const { format: fmt, settings } = parseWriterOptions(opts.printFormat);
  const paramMap = Object.fromEntries(settings);

  const inlineInput = probe.format?.filename.startsWith("data:") ?? false;
  const stdinAudio = !!probe.format && ["wav", "mp3"].includes(probe.format.format_name) && (isStdin(probe.format.filename) || inlineInput);
  let audioBitrate = 0;
  if (stdinAudio) {
    const streams: MediaProbeStream[] = [];
    yield { rows: probe.streams, render(row) {
      const stream = row as MediaProbeStream;
      streams.push(stream);
      audioBitrate += Number(stream.bit_rate ?? 0);
      return [];
    } };
    probe = { ...probe, streams };
  }

  const projectSideData = (row: Record<string, unknown>, parent: string): Record<string, unknown> => {
    const fields = entryFilter.get(`${parent}_side_data`), allowed = entryFilter.get(parent);
    if (fields === null || fields === undefined &&
        (entryFilter.size === 0 || allowed === undefined && !entryFilter.has(`${parent}_tags`) && !entryFilter.has(`${parent}_disposition`) || allowed === null || allowed?.has("side_data_list"))) return row;
    return Object.fromEntries(Object.entries(row).filter(([key]) => fields?.has(key)));
  };

  const filterObject = (
    obj: Record<string, unknown>,
    sectionName: string,
    ...nestedSections: string[]
  ): Record<string, unknown> => {
    const rowSection = sectionName === "program_stream" ? "stream" : sectionName;
    obj = optionalFields(obj, rowSection, opts.showOptionalFields, opts.printFormat);
    // Omit absent metadata before selection; filtering real tags may still leave an empty section.
    if (obj.tags && Object.keys(obj.tags).length === 0) delete obj.tags;
    else if (obj.tags) obj.tags = optionalFields(obj.tags as Record<string, unknown>,
      `${rowSection}_tags`, opts.showOptionalFields, opts.printFormat);
    if (opts.bitexact) applyBitexact(obj, rowSection);
    if (opts.sexagesimal) obj = sexagesimalRow(obj, rowSection);
    if (opts.unit && !opts.prefix && (rowSection === "stream" || rowSection === "format")) {
      obj = { ...obj };
      for (const [key, suffix] of Object.entries({ sample_rate: "Hz", bit_rate: "bit/s", size: "byte", start_time: "s", duration: "s" })) {
        const value = obj[key];
        if (value !== undefined && value !== "N/A" && !(suffix === "s" && opts.sexagesimal))
          obj[key] = `${value} ${suffix}`;
      }
    }
    if (opts.prefix) obj = prefixRow(obj, rowSection, opts.byteBinaryPrefix, opts.unit);
    if (entryFilter.size === 0) return obj;
    const allowed = entryFilter.get(sectionName);
    if (allowed === undefined && sectionName !== "frame" && sectionName !== "subtitle" &&
        !entryFilter.has(`${sectionName}_side_data`) && !nestedSections.some(section => entryFilter.has(section))) return obj;

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === "side_data_list" && Array.isArray(v)) {
        const fields = entryFilter.get(`${sectionName}_side_data`);
        if (fields === null || (fields === undefined && (allowed === null || allowed?.has(k)))) out[k] = v;
        else if (fields?.size || sectionName === "packet" || sectionName === "frame" || sectionName === "stream" && fmt === "json") {
          // Text writers project each child only when they reach it, before output admission.
          out[k] = ["json", "ini", "xml"].includes(fmt) ? v.map(row => projectSideData(row, sectionName)) : v;
        }
        continue;
      }
      if (nestedSections.includes(`${sectionName}_${k}`) && v && typeof v === "object") {
        const allowedNested = entryFilter.get(`${sectionName}_${k}`);
        if (allowedNested !== undefined) {
          if (allowedNested === null) {
            out[k] = v;
          } else if (allowedNested.size > 0) {
            out[k] = Object.fromEntries(Object.entries(v).filter(([key]) => allowedNested.has(k === "tags" ? key.toLowerCase() : key)));
          }
        } else if (sectionName === "packet" || allowed === null || allowed?.has(k)) {
          out[k] = v;
        }
        continue;
      }
      if (allowed === null || allowed?.has(k)) {
        out[k] = v;
      }
    }
    return out;
  };

  const includeStreams = opts.showStreams || includesEntries(entryFilter, "streams");
  const includeFormat = opts.showFormat || includesEntries(entryFilter, "format");
  const includePackets = opts.showPackets || includesEntries(entryFilter, "packets");
  const includeFrames = opts.showFrames || includesEntries(entryFilter, "frames");
  const includeChapters = opts.showChapters || includesEntries(entryFilter, "chapters");
  const includePrograms = opts.showPrograms || includesEntries(entryFilter, "programs");
  const includeGroups = opts.showStreamGroups || includesEntries(entryFilter, "stream_groups");
  const includePixelFormats = opts.showPixelFormats || includesEntries(entryFilter, "pixel_formats");
  const includeLibraryVersions = opts.showLibraryVersions || includesEntries(entryFilter, "library_versions");
  const version = opts.showProgramVersion || includesEntries(entryFilter, "program_version") ? filterObject(programVersion, "program_version") : undefined;
  const pixels = includePixelFormats ? pixelFormats.map(({ flags, components, ...fields }) => {
    const row = opts.showPixelFormats || entryFilter.has("pixel_format") ? filterObject(fields, "pixel_format") : {};
    const full = opts.showPixelFormats || entryFilter.get("pixel_format") === null;
    if (full && !entryFilter.has("pixel_format_flags") || includesEntries(entryFilter, "pixel_format_flags"))
      row.flags = filterObject(flags, "pixel_format_flags");
    if (full || includesEntries(entryFilter, "pixel_format_component") || includesEntries(entryFilter, "pixel_format_components"))
      row.components = components.map(component => filterObject(component, "pixel_format_component"));
    return row;
  }) : [];

  const matchesStream = createStreamSelector(opts.selectStreams, probe.programs);
  function* prepareTags(row: Record<string, unknown>): Generator<FormatPart, Record<string, unknown>> {
    if (!row.tags) return row;
    const tags = { ...row.tags as Record<string, string | MediaProbeText> };
    yield { tags };
    return { ...row, tags };
  }
  function* prepareStream(row: unknown): Generator<FormatPart, Record<string, unknown> | undefined> {
    let stream = row as MediaProbeSourceStream;
    if (probe.format?.format_name === "webvtt" && opts.webvttKind !== undefined)
      stream = { ...stream, disposition: webvttDisposition(opts.webvttKind) };
    const selection = matchesStream(stream);
    if (typeof selection !== "boolean") yield selection;
    if (!(typeof selection === "boolean" ? selection : selection.matches)) return;
    const recordCount = (probe.format?.format_name === "wav" || probe.format?.format_name === "w64") && stream.codec_type === "audio" && stream.duration_ts !== undefined
      ? String(Math.ceil(stream.duration_ts / wavPacketFrames(Number(stream.sample_rate),
        Math.max(1, (stream.channels ?? 1) * (stream.bits_per_sample ?? 16) / 8), opts.maxSize)))
      : stream.nb_frames ?? (stream.disposition?.attached_pic ? "1" : "0");
    const { nb_read_frames, nb_read_packets, codecData, ...fields } = stream;
    const metadata: Record<string, unknown> = { ...fields };
    if (probe.format?.format_name === "pjs" || probe.format?.format_name === "ass" || probe.format?.format_name === "srt" || probe.format?.format_name === "realtext" || probe.format?.format_name === "jacosub" || probe.format?.format_name === "subviewer1" || probe.format?.format_name === "stl" || probe.format?.format_name === "microdvd" || probe.format?.format_name === "mpl2" || probe.format?.format_name === "sami" || probe.format?.format_name === "aqtitle" || probe.format?.format_name === "vplayer") {
      // Cue timing and observed packets do not declare standalone subtitle statistics.
      delete metadata.duration_ts;
      delete metadata.duration;
      delete metadata.nb_frames;
    }
    if (probe.format?.format_name === "wav" && stream.codec_type === "audio" && stream.codec_name?.startsWith("pcm_"))
      metadata.initial_padding ??= 0;
    // WAV has no public stream IDs; the parser's track ID is internal.
    if (probe.format?.format_name === "wav") delete metadata.id;
    if (opts.showPrivateData === false) {
      delete metadata.is_avc;
      delete metadata.nal_length_size;
    }
    if (codecData) {
      const fields = entryFilter.get("stream");
      if (opts.showData && (!fields || fields.has("extradata"))) {
        if (codecData instanceof Uint8Array) metadata.extradata = "\n" + [...packetHexRows(codecData)].join("");
        else if (probe.packetSource) metadata.extradata = packetSourceData(probe.packetSource, codecData.offset, codecData.length);
      }
      if (opts.showDataHash && (!fields || fields.has("extradata_hash"))) {
        if (codecData instanceof Uint8Array) metadata.extradata_hash = packetHash(codecData, opts.showDataHash);
        else if (probe.packetSource) metadata.extradata_hash = packetSourceHash(probe.packetSource, codecData.offset, codecData.length, opts.showDataHash);
      }
    }
    if (stdinAudio) { delete metadata.duration; delete metadata.duration_ts; }
    const counted = { ...metadata,
      ...((opts.countFrames || includeFrames) && (nb_read_frames ?? recordCount) !== "0" ? { nb_read_frames: nb_read_frames ?? recordCount } : {}),
      ...((opts.countPackets || includePackets) && (nb_read_packets ?? recordCount) !== "0" ? { nb_read_packets: nb_read_packets ?? recordCount } : {})
    };
    if (includePrograms && probe.programs?.length) {
      programStreams.set(stream.index, yield* prepareTags(filterObject({ ...counted },
        "program_stream", "program_stream_tags", "program_stream_disposition")));
    }
    return includeStreams ? yield* prepareTags(filterObject(counted, "stream", "stream_tags", "stream_disposition")) : counted;
  }
  // Resolve stream ordinals once, including for one-shot asynchronous metadata.
  // Only retain selected metadata when it will also be printed.
  const selectedIndices = (opts.selectStreams && (includePackets || includeFrames) || includePrograms && probe.programs?.length) ? new Set<number>() : undefined;
  const selectedStreams: Record<string, unknown>[] = [];
  const programStreams = new Map<number, Record<string, unknown>>();
  if (selectedIndices) {
    yield { rows: probe.streams, *render(row) {
      const stream = yield* prepareStream(row);
      if (stream === undefined) return;
      selectedIndices.add((row as MediaProbeStream).index);
      if (includeStreams) selectedStreams.push(stream);
    } };
  }
  const streams = selectedIndices ? selectedStreams : probe.streams;
  const programs = includePrograms ? (probe.programs ?? []).map(program => {
    const { streams: members, tags, ...fields } = program;
    const row = opts.showPrograms || entryFilter.has("program") ? filterObject(fields, "program", "program_tags") : {};
    if (entryFilter.has("program_tags")) Object.assign(row, filterObject({ tags }, "program", "program_tags"));
    else if (opts.showPrograms || entryFilter.get("program") === null) row.tags = tags;
    row.streams = members.flatMap(member => {
      const selected = programStreams.get(member.index);
      return selected ? [selected] : [];
    });
    return row;
  }) : [];
  const prepareRecord = (row: unknown, section: string): Record<string, unknown> | undefined => {
    let record = row as Record<string, unknown>;
    if (selectedIndices && !selectedIndices.has(record.stream_index as number)) return;
    const dataOffset = record.dataOffset;
    if (dataOffset !== undefined) {
      record = { ...record };
      delete record.dataOffset;
    }
    const payload = section === "packet" ? probe.packetData?.get(`${record.stream_index}:${dataOffset ?? record.pos}:${record.size}`)
      ?? probe.packetData?.get(`${record.pos}:${record.size}`) : undefined;
    if (section === "packet" && record.data_hash === undefined && opts.showDataHash && (!entryFilter.has("packet") || entryFilter.get("packet") === null || entryFilter.get("packet")!.has("data_hash"))) {
      if (!payload && !probe.packetSource) throw new Error("Packet data is unavailable for this input format");
      record = { ...record, data_hash: payload ? packetHash(payload, opts.showDataHash)
        : packetSourceHash(probe.packetSource!, Number(record.pos), Number(record.size), opts.showDataHash) };
    }
    if (section === "packet" && record.data === undefined && opts.showData && (!entryFilter.has("packet") || entryFilter.get("packet") === null || entryFilter.get("packet")!.has("data"))) {
      if (!payload && !probe.packetSource) throw new Error("Packet data is unavailable for this input format");
      record = { ...record, data: payload ? "\n" + [...packetHexRows(payload)].join("")
        : packetSourceData(probe.packetSource!, Number(record.pos), Number(record.size)) };
    }
    if ((section === "packet" || section === "frame") && opts.unit && !opts.prefix) {
      record = { ...record };
      const sizeKey = section === "packet" ? "size" : "pkt_size";
      const timeKeys = section === "packet" ? ["pts_time", "dts_time", "duration_time"]
        : ["pts_time", "pkt_dts_time", "best_effort_timestamp_time", "duration_time"];
      for (const key of [...timeKeys, sizeKey]) {
        const value = record[key];
        if (value !== undefined && value !== "N/A" && (key === sizeKey || !opts.sexagesimal))
          record[key] = `${value} ${key === sizeKey ? "byte" : "s"}`;
      }
    }
    if (section === "frame" && record.media_type === "subtitle" && record.format !== undefined) {
      // Keep stream identity and packet DTS internally for selection and interleaving.
      record = { ...record };
      delete record.stream_index;
      delete record.pkt_dts;
      section = "subtitle";
    }
    const prepared = filterObject(record, section, `${section}_tags`);
    // File-based images and reconstructed packets have no file position.
    if (section === "packet" && (probe.format?.format_name === "image2" || record.pos === "-1")) delete prepared.pos;
    if (section === "frame" && opts.showLog) prepared.logs = [];
    return prepared;
  };
  const format: Record<string, unknown> = { ...probe.format };
  if (opts.explicitFormat === "gif") format.probe_score = 0;
  if (opts.printFilename !== undefined) format.filename = new StringValidation(opts.printFormat).replace(opts.printFilename);
  if (format.format_name === "pjs" || format.format_name === "webvtt" || format.format_name === "ass" || format.format_name === "srt" || format.format_name === "realtext" || format.format_name === "jacosub" || format.format_name === "subviewer1" || format.format_name === "stl" || format.format_name === "microdvd" || format.format_name === "mpl2" || format.format_name === "sami" || format.format_name === "aqtitle" || format.format_name === "vplayer") {
    // Cue timestamps do not declare container timing.
    delete format.start_time;
    delete format.duration;
  }
  if (format.format_name === "webvtt") delete format.bit_rate;
  if (inlineInput) delete format.size;
  if (stdinAudio) {
    delete format.duration;
    delete format.size;
    format.bit_rate = String(audioBitrate);
  }
  if (!stdinAudio && probe.format?.format_name === "mp3" && Number(format.duration) > 0)
    format.bit_rate = String(Math.floor(Number(format.size) * 8 / Number(format.duration)));
  if (!stdinAudio && format.format_name === "wav" && Array.isArray(probe.streams)) {
    const stream = probe.streams[0];
    if (stream?.duration_ts !== undefined) {
      // Container time uses integer microseconds, independently of stream time.
      const duration = Math.round(stream.duration_ts * 1_000_000 / Number(stream.sample_rate)) / 1_000_000;
      format.duration = duration.toFixed(6);
      format.bit_rate = String(duration ? Math.floor(Number(format.size) * 8 / duration) : 0);
    }
  }
  const finalFormat = includeFormat && probe.format
    ? yield* prepareTags(filterObject(format, "format", "format_tags"))
    : undefined;

  if (fmt === "json") {
    const sections: { name: string; rows?: Iterable<unknown> | AsyncIterable<unknown>; value?: unknown }[] = [];
    if (version) sections.push({ name: "program_version", value: version });
    if (includeLibraryVersions) sections.push({ name: "library_versions", rows: [] });
    if (includePixelFormats) sections.push({ name: "pixel_formats", rows: pixels });
    if (includePrograms) sections.push({ name: "programs", rows: programs });
    if (includeGroups) sections.push({ name: "stream_groups", rows: [] });
    if (includePackets && includeFrames) {
      sections.push({ name: "packets_and_frames", rows: interleaveProbeRecords(probe.packets ?? [], probe.frames ?? []) });
    } else {
      if (includePackets && probe.packets) sections.push({ name: "packets", rows: probe.packets });
      if (includeFrames && probe.frames) sections.push({ name: "frames", rows: probe.frames });
    }
    if (includeStreams) sections.push({ name: "streams", rows: streams });
    if (includeChapters) sections.push({ name: "chapters", rows: probe.chapters });
    if (probe.error) sections.push({ name: "error", value: probe.error });
    if (finalFormat !== undefined) sections.push({ name: "format", value: finalFormat });
    const compact = parseWriterBoolean(paramMap.compact ?? "0");
    const indent = "    ";
    yield "{";
    let firstSection = true;
    for (const section of sections) {
      yield (firstSection ? "" : ",") + "\n" + indent + JSON.stringify(section.name) + ": ";
      firstSection = false;
      if (section.rows) {
        yield "[";
        let firstRow = true;
        yield { rows: section.rows, *render(row) {
          if (section.name === "streams") { row = selectedIndices ? row : yield* prepareStream(row); if (row === undefined) return; }
          else if (section.name === "packets_and_frames") {
            const { type, record } = row as { type: string; record: unknown };
            row = prepareRecord(record, type);
            if (row === undefined) return;
            row = { type, ...row as Record<string, unknown> };
          }
          else if (section.name === "packets" || section.name === "frames") {
            row = prepareRecord(row, section.name === "packets" ? "packet" : "frame");
            if (row === undefined) return;
          }
          else if (section.name === "chapters") {
            const chapter = { ...filterObject(row as Record<string, unknown>, "chapter", "chapter_tags") };
            if (chapter.tags && Object.keys(chapter.tags).length === 0) delete chapter.tags;
            row = chapter;
          }
          yield (firstRow ? "" : ",") + "\n" + indent.repeat(2);
          firstRow = false;
          yield* probeJsonSteps(row, compact, 2);
        } };
        if (firstRow) yield "\n";
        yield "\n" + indent + "]";
      } else {
        yield* probeJsonSteps(section.value, compact, 1);
      }
    }
    if (firstSection) yield "\n";
    yield "\n}\n";
    return;
  }
  const noWrappers =
    parseWriterBoolean(paramMap.noprint_wrappers ?? "0");
  const noKey = parseWriterBoolean(paramMap.nokey ?? (fmt === "csv" ? "1" : "0"));

  function probeEntries(section: Record<string, unknown>, tagPrefix: string, dispositionPrefix: string): [string, unknown][] {
    return Object.entries(section).flatMap(([key, value]) =>
      (key === "tags" || key === "disposition" || key === "flags") && value && typeof value === "object"
        ? Object.entries(value).map(([tag, text]): [string, unknown] => [(key === "tags" ? tagPrefix : key === "flags" ? "flags" + (fmt === "flat" ? paramMap.sep_char ?? "." : ":") : dispositionPrefix) + (key === "tags" && fmt === "flat" ? flatKey(tag) : tag), text])
        : [[key, value]]
    );
  }

  function probeText(value: unknown, separator = "."): ProbeOutputPart {
    const escape = paramMap.escape ?? (fmt === "csv" ? "csv" : "c");
    const mode = fmt === "flat" ? "flat" : escape === "none" ? "plain" : escape === "csv" ? "csv" : "compact";
    if (isProbeText(value)) return { text: value, mode, separator };
    if (fmt === "flat" && (typeof value === "number" || typeof value === "bigint")) return String(value);
    const text = String(value);
    if (mode === "plain") return text;
    if (mode === "csv") {
      return [separator, '"', "\n", "\r"].some(character => text.includes(character))
        ? '"' + text.replaceAll('"', '""') + '"'
        : text;
    }
    let escaped = "";
    for (const character of text) {
      if (character === "\n") escaped += "\\n";
      else if (character === "\r") escaped += "\\r";
      else if (character === "\\" || (fmt === "flat" ? character === '"' : character === separator)) escaped += "\\" + character;
      else escaped += character;
    }
    return fmt === "flat" ? '"' + escaped + '"' : escaped;
  }

  const qualifiedXml = fmt === "xml" && (parseWriterBoolean(paramMap.xsd_strict ?? "0") || parseWriterBoolean(paramMap.fully_qualified ?? "0"));
  if (fmt === "xml") {
    yield '<?xml version="1.0" encoding="UTF-8"?>\n';
    yield qualifiedXml
      ? '<ffprobe:ffprobe xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:ffprobe="http://www.ffmpeg.org/schema/ffprobe" xsi:schemaLocation="http://www.ffmpeg.org/schema/ffprobe ffprobe.xsd">\n'
      : "<ffprobe>\n";
  }
  if (fmt === "ini") yield "# ffprobe output\n\n";
  let firstIniSection = true;
  let streamIndex = 0;
  let xmlSectionCount = 0;
  function* render(section: Record<string, unknown>, name: string, index = 0, parentPath = ""): Generator<ProbeOutputPart> {
    if (fmt === "xml") {
      const topLevel = name === "format" || name === "error" || name === "program_version";
      if (topLevel && xmlSectionCount++ > 0) yield "\n";
      yield* xmlSection(section, name, topLevel ? 1 : 2);
    } else if (fmt === "ini") {
      const separate = !firstIniSection;
      firstIniSection = false;
      const hierarchical = parseWriterBoolean(paramMap.hierarchical ?? "1");
      const parent = includePackets && includeFrames && (name === "packet" || name === "frame") ? "packets_and_frames" : name + "s";
      const path = name === "format" || name === "error" || name === "program_version" ? name : `${hierarchical ? parent + "." : ""}${name}.${index}`;
      const { streams: members, ...fields } = section;
      if (name === "pixel_format" && Array.isArray(fields.components)) {
        const { components, ...descriptor } = fields;
        yield* iniSection(descriptor, parentPath + path, separate);
        for (const [i, component] of components.entries()) yield* iniSection(component, `${parentPath}${path}.${hierarchical ? "components." : ""}component.${i}`);
      } else yield* iniSection(fields, parentPath + path, separate);
      if (Array.isArray(members)) for (const [i, member] of members.entries()) yield* render(member, "stream", i, path + ".");
    } else if (fmt === "csv" || fmt === "compact") {
      const sep = paramMap.item_sep ?? (fmt === "csv" ? "," : "|");
      const printSection = parseWriterBoolean(paramMap.print_section ?? "1");
      let first = true;
      if (printSection && name !== "side_data") {
        yield name;
        if (name === "chapter") yield sep;
        else first = false;
      }
      for (const [key, value] of probeEntries(section, "tag:", "disposition:")) {
        if (value === undefined || typeof value === "object" && !isProbeText(value)) continue;
        if (!first) yield sep;
        first = false;
        if (!noKey) yield `${name === "side_data" ? parentPath : ""}${key}=`;
        yield probeText(value, sep);
      }
      if (opts.showOptionalFields === "never" && section.tags && Object.keys(section.tags).length === 0 && !first) yield sep;
      if (Array.isArray(section.side_data_list)) for (const [i, row] of section.side_data_list.entries()) {
        if (!first || i > 0) yield sep;
        first = false;
        let type = "";
        for (const char of String(row.side_data_type)) {
          type += char >= "0" && char <= "9" || char >= "a" && char <= "z" || char >= "A" && char <= "Z" ? char.toLowerCase() : "_";
        }
        yield* render(projectSideData(row, name), "side_data", i, `side_datum/${type}:`);
      }
      if (Array.isArray(section.streams)) for (const [i, member] of section.streams.entries()) {
        if (i === 0 && !first) yield sep;
        yield* render(member, "stream", i);
      }
      if (name === "pixel_format" && Array.isArray(section.components) && section.components.length) {
        for (const [i, component] of section.components.entries()) {
          if (i === 0 && !first) yield sep;
          yield* render(component, "component", i);
        }
        return;
      }
      if (name !== "side_data") yield "\n";
    } else if (fmt === "flat") {
      const sep = paramMap.sep_char ?? ".";
      const hierarchical = parseWriterBoolean(paramMap.hierarchical ?? "1");
      const parent = name === "side_data" ? "side_data_list" : includePackets && includeFrames && (name === "packet" || name === "frame") ? "packets_and_frames" : name + "s";
      const prefix = parentPath + (["program", "stream", "packet", "frame", "chapter", "pixel_format", "component", "side_data"].includes(name)
        ? `${hierarchical ? parent + sep : ""}${name}${sep}${index}${sep}`
        : `${name}${sep}`);
      for (const [key, value] of probeEntries(section, `tags${sep}`, `disposition${sep}`)) {
        if (value === undefined || typeof value === "object" && !isProbeText(value)) continue;
        yield `${prefix}${key}=`; yield probeText(value); yield "\n";
      }
      if (Array.isArray(section.side_data_list)) for (const [i, row] of section.side_data_list.entries())
        yield* render(projectSideData(row, name), "side_data", i, prefix);
      if (Array.isArray(section.streams)) for (const [i, member] of section.streams.entries()) yield* render(member, "stream", i, prefix);
      if (name === "pixel_format" && Array.isArray(section.components)) for (const [i, component] of section.components.entries()) yield* render(component, "component", i, prefix);
    } else {
      const wrapper = name.toUpperCase();
      if (!noWrappers) yield `[${wrapper}]\n`;
      for (const [key, value] of Object.entries(section)) {
        if (value === undefined) continue;
        if ((key === "tags" || key === "disposition" || key === "flags") && value && typeof value === "object") {
          for (const [tag, text] of Object.entries(value)) {
            if (!noKey) yield `${key === "tags" ? "TAG" : key.toUpperCase()}:${tag}=`;
            yield isProbeText(text) ? { text, mode: "plain" } : String(text); yield "\n";
          }
        } else if (typeof value !== "object") yield (noKey ? String(value) : `${key}=${String(value)}`) + "\n";
      }
      if (Array.isArray(section.side_data_list)) for (const [i, row] of section.side_data_list.entries())
        yield* render(projectSideData(row, name), "side_data", i);
      if (Array.isArray(section.streams)) for (const [i, member] of section.streams.entries()) yield* render(member, "stream", i);
      if (name === "pixel_format") {
        if (Array.isArray(section.components)) for (const component of section.components) yield* render(component, "component");
      }
      if (!noWrappers) yield `[/${wrapper}]\n`;
    }
  }
  if (version) yield* render(version, "program_version");
  if (fmt === "xml" && includeLibraryVersions) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <library_versions>\n    </library_versions>\n";
  if (fmt === "xml" && includePixelFormats) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <pixel_formats>\n";
  for (const [index, pixel] of pixels.entries()) yield* render(pixel, "pixel_format", index);
  if (fmt === "xml" && includePixelFormats) yield "    </pixel_formats>\n";
  let packetIndex = 0, frameIndex = 0;
  if (includePackets && includeFrames) {
    if (fmt === "xml") yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <packets_and_frames>\n";
    yield { rows: interleaveProbeRecords(probe.packets ?? [], probe.frames ?? []), *render(row) {
      const { type, record } = row as { type: string; record: unknown };
      const prepared = prepareRecord(record, type);
      if (prepared !== undefined) yield* render(prepared, type, type === "packet" ? packetIndex++ : frameIndex++);
    } };
    if (fmt === "xml") yield "    </packets_and_frames>\n";
  } else {
    if (fmt === "xml" && includePackets) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <packets>\n";
    if (includePackets && probe.packets) yield { rows: probe.packets, *render(row) {
      const packet = prepareRecord(row, "packet");
      if (packet !== undefined) yield* render(packet, "packet", packetIndex++);
    } };
    if (fmt === "xml" && includePackets) yield "    </packets>\n";
    if (fmt === "xml" && includeFrames) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <frames>\n";
    if (includeFrames && probe.frames) yield { rows: probe.frames, *render(row) {
      const frame = prepareRecord(row, "frame");
      if (frame !== undefined) yield* render(frame, "frame", frameIndex++);
    } };
    if (fmt === "xml" && includeFrames) yield "    </frames>\n";
  }
  if (fmt === "xml" && includePrograms) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <programs>\n";
  for (const [index, program] of programs.entries()) yield* render(program, "program", index);
  if (fmt === "xml" && includePrograms) yield "    </programs>\n";
  if (fmt === "xml" && includeGroups) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <stream_groups>\n    </stream_groups>\n";
  if (fmt === "ini") {
    if (includePrograms) yield "\n";
    if (includeGroups) yield "\n";
  }
  if (fmt === "xml" && includeStreams) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <streams>\n";
  if (includeStreams) yield { rows: streams, *render(row) {
    const stream = selectedIndices ? row as Record<string, unknown> : yield* prepareStream(row);
    if (stream !== undefined) yield* render(stream, "stream", streamIndex++);
  } };
  if (fmt === "xml" && includeStreams) yield "    </streams>\n";
  if (fmt === "xml" && includeChapters) yield (xmlSectionCount++ > 0 ? "\n" : "") + "    <chapters>\n";
  let chapterIndex = 0;
  if (includeChapters) yield { rows: probe.chapters, *render(row) {
    yield* render(filterObject(row as Record<string, unknown>, "chapter", "chapter_tags"), "chapter", chapterIndex++);
  } };
  if (fmt === "xml" && includeChapters) yield "    </chapters>\n";
  if (finalFormat) yield* render(finalFormat, "format");
  if (probe.error) yield* render(probe.error, "error");
  if (fmt === "xml") yield qualifiedXml ? "</ffprobe:ffprobe>\n" : "</ffprobe>\n";
}

function isImagePipe(codec: string | undefined, bytes: Uint8Array): boolean {
  // Netpbm pipe probes require a newline, then a digit or comment marker.
  return codec === "bmp" || codec === "mjpeg" || codec === "png" || codec === "tiff" || codec === "qoi" || codec === "exr" || bytes[0] === 0x50
    && bytes[1]! >= 0x34 && bytes[1]! <= 0x37 && bytes[2] === 0x0a
    && (bytes[3] === 0x23 || bytes[3]! >= 0x30 && bytes[3]! <= 0x39);
}

let defaultAstPluginsCache: readonly MediaAstPlugin[] | undefined;
let defaultRegistryCache: ReturnType<typeof createMediaAstRegistry> | undefined;

export function getDefaultMediaRegistry(): { astPlugins: readonly MediaAstPlugin[]; registry: ReturnType<typeof createMediaAstRegistry> } {
  if (!defaultAstPluginsCache || !defaultRegistryCache) {
    defaultAstPluginsCache = allMediaAsts();
    defaultRegistryCache = createMediaAstRegistry(defaultAstPluginsCache);
  }
  return { astPlugins: defaultAstPluginsCache, registry: defaultRegistryCache };
}

function parseProbeArguments(args: readonly string[]) {
  let printFormat = "default", showError = false, showFormat = false, showStreams = false,
    showPackets = false, showFrames = false, showChapters = false, showPrograms = false,
    countFrames = false, countPackets = false, showData = false, unit = false, sexagesimal = false, prefix = false, byteBinaryPrefix = false;
  let showProgramVersion = false, showLibraryVersions = false, showPixelFormats = false, showStreamGroups = false;
  let showSections = false, hideBanner = false;
  let findStreamInfo = true, ignoreLoop = true;
  let advancedEditList = true, ignoreEditList = false;
  let printFilename: string | undefined;
  let showLog = 0;
  let showPrivateData = true;
  let bitexact = false;
  let webvttKind: number | undefined;
  let useTfdt = true;
  let exportXmp = false;
  let ignoreLength = false, exportPathMetadata = false, segmentTimeMetadata = false, safe = true;
  let tsFromFile = 0, startNumber = 0, startNumberRange = 5;
  let patternType = "sequence", loop = false;
  let maxSize: number | undefined;
  let listSinks = false;
  let maxAlloc: number | undefined;
  let showOptionalFields: "auto" | "always" | "never" = "auto";
  let showDataHash: ReturnType<typeof packetHashAlgorithm> | undefined;
  let showEntries: string[] | undefined;
  let selectStreams: string | undefined,
    explicitFormat: string | undefined, inputTarget: string | undefined, allowedExtensions: string | undefined;
  let outputTarget: string | undefined;
  let videoSize: string | undefined, pixelFormat: string | undefined, frameRate: string | undefined;
  let readIntervals: ReturnType<typeof parseReadIntervals> | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const booleanArg = arg.startsWith("-no") ? `-${arg.slice(3)}` : arg;
    const enabled = booleanArg === arg;
    const value = () => {
      const next = args[++i];
      if (next === undefined) throw new Error(`Missing value for ${arg}`);
      return next;
    };
    if (arg === "-v" || arg === "-loglevel") value();
    else if (arg === "-sinks") {
      const device = value();
      if (device !== "lavfi") throw new Error(`Unsupported sink device ${device}`);
      listSinks = true;
      break;
    }
    else if (arg === "-max_alloc") maxAlloc = parseMaxAlloc(value());
    else if (booleanArg === "-sections") showSections = enabled;
    else if (arg === "-find_stream_info" || arg === "-nofind_stream_info") findStreamInfo = arg === "-find_stream_info";
    else if (arg === "-max_size") {
      maxSize = parseMaxSize(value());
    }
    else if (arg === "-min_delay" || arg === "-max_gif_delay") {
      const text = value(), delay = Number(text);
      const maximum = arg === "-max_gif_delay" ? 65535 : 6000;
      if (!text.trim() || !Number.isInteger(delay) || delay < 0 || delay > maximum)
        throw new Error(`${arg} requires an integer from 0 to ${maximum}`);
      // FFmpeg n7's GIF parser uses authored nonzero delays, otherwise 10,
      // independently of the demuxer's delay options.
    }
    else if (arg === "-loop") {
      const text = value().toLowerCase();
      if (!["0", "1", "false", "true", "no", "yes", "off", "on"].includes(text))
        throw new Error("-loop requires 0, 1, true, false, yes, no, on or off");
      loop = ["1", "true", "yes", "on"].includes(text);
    }
    else if (arg === "-ignore_loop") {
      const loop = value().toLowerCase();
      if (["1", "true", "yes", "on"].includes(loop)) ignoreLoop = true;
      else if (["0", "false", "no", "off"].includes(loop)) ignoreLoop = false;
      else throw new Error("-ignore_loop requires 0, 1, true, false, yes, no, on or off");
    }
    else if (arg === "-advanced_editlist" || arg === "-ignore_editlist") {
      const edit = value().toLowerCase();
      if (!["0", "1", "false", "true", "no", "yes", "off", "on"].includes(edit))
        throw new Error(`${arg} requires 0, 1, true, false, yes, no, on or off`);
      const enabled = ["1", "true", "yes", "on"].includes(edit);
      if (arg === "-advanced_editlist") advancedEditList = enabled;
      else ignoreEditList = enabled;
    }
    else if (arg === "-ignore_length") {
      const length = value().toLowerCase();
      if (["1", "true", "yes", "on"].includes(length)) ignoreLength = true;
      else if (["0", "false", "no", "off"].includes(length)) ignoreLength = false;
      else throw new Error("-ignore_length requires 0, 1, true, false, yes, no, on or off");
    }
    else if (arg === "-segment_time_metadata" || arg === "-safe") {
      const enabled = value();
      if (enabled !== "0" && enabled !== "1") throw new Error(`${arg} requires 0 or 1`);
      if (arg === "-safe") safe = enabled === "1";
      else segmentTimeMetadata = enabled === "1";
    }
    else if (arg === "-kind") {
      webvttKind = parseWebvttKind(value());
    }
    else if (arg === "-use_tfdt") {
      const clock = value().toLowerCase();
      if (["1", "true", "yes", "on"].includes(clock)) useTfdt = true;
      else if (["0", "false", "no", "off"].includes(clock)) useTfdt = false;
      else throw new Error("-use_tfdt requires 0, 1, true, false, yes, no, on or off");
    }
    else if (arg === "-export_xmp") {
      const enabled = value().toLowerCase();
      if (["1", "true", "yes", "on"].includes(enabled)) exportXmp = true;
      else if (["0", "false", "no", "off"].includes(enabled)) exportXmp = false;
      else throw new Error("-export_xmp requires 0, 1, true, false, yes, no, on or off");
    }
    else if (arg === "-export_path_metadata") {
      const enabled = value().toLowerCase();
      if (["1", "true", "yes", "on"].includes(enabled)) exportPathMetadata = true;
      else if (["0", "false", "no", "off"].includes(enabled)) exportPathMetadata = false;
      else throw new Error("-export_path_metadata requires 0, 1, true, false, yes, no, on or off");
    }
    else if (booleanArg === "-hide_banner") hideBanner = enabled;
    else if (arg === "-output_format" || arg === "-of" || arg === "-print_format") printFormat = value();
    else if (arg === "-o") {
      const target = value();
      if (outputTarget !== undefined) throw new Error("Output file already specified");
      outputTarget = target;
    }
    else if (arg === "-print_filename") printFilename = value();
    else if (booleanArg === "-bitexact") bitexact = enabled;
    else if (arg === "-show_optional_fields") showOptionalFields = parseOptionalFields(value(), showOptionalFields);
    else if (booleanArg === "-prefix") prefix = enabled;
    else if (booleanArg === "-byte_binary_prefix") byteBinaryPrefix = enabled;
    else if (arg === "-pretty") unit = prefix = byteBinaryPrefix = sexagesimal = true;
    else if (booleanArg === "-sexagesimal") sexagesimal = enabled;
    else if (booleanArg === "-show_error") showError = enabled;
    else if (booleanArg === "-show_format") showFormat = enabled;
    else if (booleanArg === "-show_streams") showStreams = enabled;
    else if (booleanArg === "-private" || booleanArg === "-show_private_data") showPrivateData = enabled;
    else if (arg === "-show_data_hash") showDataHash = packetHashAlgorithm(value());
    else if (booleanArg === "-unit") unit = enabled;
    else if (booleanArg === "-show_data") showData = enabled;
    else if (booleanArg === "-show_packets") {
      showPackets = enabled;
      if (enabled) showEntries?.push("packets");
    }
    else if (booleanArg === "-show_frames") {
      showFrames = enabled;
      if (enabled) showEntries?.push("frames");
    }
    else if (booleanArg === "-show_chapters") showChapters = enabled;
    else if (booleanArg === "-show_programs") showPrograms = enabled;
    else if (booleanArg === "-show_program_version") showProgramVersion = enabled;
    else if (booleanArg === "-show_library_versions") showLibraryVersions = enabled;
    else if (arg === "-show_versions") showProgramVersion = showLibraryVersions = true;
    else if (booleanArg === "-show_pixel_formats") showPixelFormats = enabled;
    else if (booleanArg === "-show_stream_groups") showStreamGroups = enabled;
    else if (arg === "-show_log") {
      const level = value();
      showLog = Number(level);
      if (!level.trim() || !Number.isInteger(showLog) || showLog < -2147483648 || showLog > 2147483647)
        throw new Error("-show_log requires an integer from -2147483648 to 2147483647");
    }
    else if (booleanArg === "-count_frames") countFrames = enabled;
    else if (booleanArg === "-count_packets") countPackets = enabled;
    else if (arg === "-select_streams") selectStreams = value();
    else if (arg === "-show_entries") {
      const entries = value();
      for (const { section } of parseEntrySelections(entries)) {
        if (!probeSections.has(section))
          throw new Error(`No match for section '${section}'\nFailed to set value '${entries}' for option 'show_entries': Invalid argument`);
      }
      (showEntries ??= []).push(entries);
    }
    else if (arg === "-read_intervals") readIntervals = parseReadIntervals(value());
    else if (arg === "-f") explicitFormat = value();
    else if (arg === "-video_size") videoSize = value();
    else if (arg === "-pixel_format") pixelFormat = value();
    else if (arg === "-framerate") frameRate = value();
    else if (arg === "-pattern_type") {
      patternType = value();
      if (patternType !== "sequence" && patternType !== "glob" && patternType !== "none") throw new Error("-pattern_type requires sequence, glob or none");
    }
    else if (arg === "-start_number") {
      const initial = value();
      startNumber = Number(initial);
      if (!initial.trim() || !Number.isInteger(startNumber) || startNumber < 0 || startNumber > 2147483647)
        throw new Error("-start_number requires an integer from 0 to 2147483647");
    }
    else if (arg === "-start_number_range") {
      const range = value();
      startNumberRange = Number(range);
      if (!range.trim() || !Number.isInteger(startNumberRange) || startNumberRange < 1 || startNumberRange > 2147483647)
        throw new Error("-start_number_range requires an integer from 1 to 2147483647");
    }
    else if (arg === "-ts_from_file") {
      const mode = value();
      const namedMode = ["none", "sec", "ns"].indexOf(mode);
      if (namedMode < 0 && !["0", "1", "2"].includes(mode)) throw new Error("-ts_from_file requires 0, 1 or 2 (none, sec or ns)");
      tsFromFile = namedMode < 0 ? Number(mode) : namedMode;
    }
    else if (arg === "-allowed_extensions") allowedExtensions = value();
    else {
      const input = arg === "-i" ? value() : arg;
      if (arg !== "-i" && input.startsWith("-") && input !== "-") throw new Error(`Unknown option ${input}`);
      if (inputTarget !== undefined) throw new Error("Expected one input");
      inputTarget = input;
    }
  }

  if (selectStreams) {
    let spec = selectStreams;
    while (spec) {
      if (spec.startsWith("p:")) {
        const [, id, ...suffix] = spec.split(":");
        if (!id || parseStreamOrdinal(id.startsWith("+") ? id.slice(1) : id) === undefined) {
          throw new Error(`Invalid stream specifier: ${selectStreams}`);
        }
        spec = suffix.join(":");
      } else if (["v", "V", "a", "s", "d", "t"].includes(spec.split(":")[0]!) && spec.includes(":")) {
        spec = spec.slice(2);
      } else break;
    }
    const [kind, ...parts] = spec.split(":");
    const index = parts.length === 0 ? kind! : parts[0]!;
    const numeric = parseStreamOrdinal(index) !== undefined;
    const id = spec.startsWith("i:") ? spec.slice(2)
      : spec.startsWith("#") ? spec.slice(1) : "";
    const validId = parseStreamId(id) !== undefined;
    const valid = spec === "u" || spec === "" || kind === "m" && parts.length > 0
      || ["v", "V", "a", "s", "d", "t"].includes(kind!) && parts.length === 0
      || parts.length === 0 && numeric || validId;
    if (!valid) throw new Error(`Invalid stream specifier: ${selectStreams}`);
  }
  const { format: writer, settings } = parseWriterOptions(printFormat);
  const writerOptions: Record<string, readonly string[]> = {
    json: ["compact"],
    default: ["nokey", "noprint_wrappers"],
    compact: ["nokey", "print_section", "item_sep", "escape"],
    csv: ["nokey", "print_section", "item_sep", "escape"],
    flat: ["sep_char", "hierarchical"],
    xml: ["fully_qualified", "xsd_strict"],
    ini: ["hierarchical"]
  };
  if (!Object.hasOwn(writerOptions, writer)) throw new Error(`Unknown output format ${writer}`);
  let xsdStrict = false;
  for (const [key, value] of settings) {
    if (stringValidationOption(key, value)) continue;
    if (!writerOptions[writer]!.includes(key))
      throw new Error(`Unsupported writer option ${key}`);
    if (key === "escape" && !["c", "csv", "none"].includes(value))
      throw new Error(`Invalid escape mode ${value}`);
    if (key !== "item_sep" && key !== "sep_char" && key !== "escape") {
      const enabled = parseWriterBoolean(value);
      if (key === "xsd_strict") xsdStrict = enabled;
    }
    if ((writer === "compact" || writer === "csv") && key === "item_sep" && encodeUtf8(value).length !== 1)
      throw new Error("Item separator must be a single byte");
  }
  if (writer === "xml" && xsdStrict && (showPrivateData || unit || prefix)) {
    const option = showPrivateData ? "private" : unit ? "unit" : "prefix";
    throw new Error(`XSD-compliant output selected but option '${option}' was selected, XML output may be non-compliant.
You need to disable such option with '-no${option}'`);
  }
  const entryFilter = parseEntryFilter(showEntries);
  showPackets ||= includesEntries(entryFilter, "packets");
  showFrames ||= includesEntries(entryFilter, "frames");
  showChapters ||= includesEntries(entryFilter, "chapters");
  showProgramVersion ||= includesEntries(entryFilter, "program_version");
  showLibraryVersions ||= includesEntries(entryFilter, "library_versions");
  if (bitexact && (showProgramVersion || showLibraryVersions))
    throw new Error("-bitexact and -show_program_version or -show_library_versions options are incompatible");
  const missingInput = !inputTarget && !listSinks && !showSections && !showProgramVersion && !showLibraryVersions && !showPixelFormats && !includesEntries(entryFilter, "pixel_formats");
  return { hideBanner, missingInput, maxAlloc, advancedEditList, ignoreEditList, findStreamInfo, ignoreLoop, bitexact, showSections, showProgramVersion, showLibraryVersions, showPixelFormats, showStreamGroups, showLog, printFormat, printFilename, showError, showPrivateData, showOptionalFields, sexagesimal, prefix, byteBinaryPrefix, unit, showFormat, showStreams, showData, showDataHash, showPackets, showFrames, showChapters, showPrograms,
    listSinks, selectStreams, showEntries, countFrames, countPackets, webvttKind, useTfdt, exportXmp, ignoreLength, maxSize, explicitFormat, outputTarget, inputTarget: inputTarget ?? "", readIntervals, allowedExtensions, videoSize, pixelFormat, frameRate, tsFromFile, startNumber, startNumberRange, patternType, loop, exportPathMetadata, segmentTimeMetadata, safe };
}

type SourceProbe = ProbeSourceRows | { oggRows: (args: readonly string[]) => AsyncIterable<TaggedAudioRow> };

async function probeSourceMetadata(context: CommandContext, plugins: readonly MediaAstPlugin[], input: MediaProbeSource, filename: string, budget: MediaBudgetTracker, records: { readWavInfoValue?: ((key: string) => boolean) | undefined; oggRecords?: boolean; findStreamInfo: boolean; showPackets: boolean; showFrames: boolean; ignoreLength: boolean; maxSize?: number | undefined; mp4Records?: { packets: boolean; frames: boolean; metadata: boolean; advancedEditList: boolean; ignoreEditList: boolean; useTfdt: boolean; exportXmp: boolean } }, onAudio: AudioProbeReady | undefined, retain: (close: () => Promise<void>) => void, detect = false): Promise<SourceProbe | undefined> {
  let sourceFailed = false;
  const source: MediaProbeSource = { size: input.size, async read(offset, length) {
    try {
      const bytes = await input.read(offset, length);
      if (bytes.length !== length) throw new Error("Truncated or invalid audio structure");
      return bytes;
    }
    catch (error) { sourceFailed = true; throw error; }
  } };
  let plugin = plugins[0];
  if (detect) {
    let header = await source.read(0, Math.min(12, input.size));
    const prefix = id3HeaderSize(header);
    if (prefix) header = await source.read(prefix, Math.min(12, input.size - prefix));
    context.signal.throwIfAborted();
    plugin = plugins.find(candidate => candidate.detect(header, filename));
  }
  if (!plugin) return undefined;
  if (plugin.id === "ircam" && !plugin.probeRecords && !plugin.probeMetadata) return probeIrcamHeader(source, budget);
  if (plugin.id === "nistsphere" && !plugin.probeRecords && !plugin.probeMetadata) {
    return probeNistSphereMetadata(source, { filename, budget });
  }
  if (plugin.id === "aiff" && !plugin.probeRecords && !plugin.probeMetadata) return probeAiffFields(source, context.signal, budget);
  if (plugin.id === "au" && !plugin.probeRecords && !plugin.probeMetadata) return probeAuHeader(source, budget);
  if (records.mp4Records && (plugin.id === "mp4" || plugin.id === "mov")) {
    const storage = new PagedStorage(context);
    retain(storage.close.bind(storage));
    const scanOptions = {
      advancedEditList: records.mp4Records.advancedEditList, ignoreEditList: records.mp4Records.ignoreEditList,
      useTfdt: records.mp4Records.useTfdt,
      budget, signal: context.signal, checkpoint: () => yieldTurn(context.signal),
      syncSamples() {
        const keys = new IntegerTable(storage);
        return { async add(sample: number) { await keys.set(BigInt(sample), 1n); }, async has(sample: number) { return await keys.get(BigInt(sample)) === 1n; } };
      }
    };
    if (records.mp4Records.metadata) return { ...await probeMp4Source(source, { ...scanOptions, filename, exportXmp: records.mp4Records.exportXmp, showPackets: records.mp4Records.packets, showFrames: records.mp4Records.frames }), packetSource: source };
    return { streams: [], chapters: [], packetSource: source,
      ...(records.mp4Records.packets ? { packets: scanMp4Packets(source, scanOptions) } : {}),
      ...(records.mp4Records.frames ? { frames: scanMp4Frames(source, scanOptions) } : {}) };
  }

  if (plugin.formatName === "ogg" && !plugin.probeRecords && !plugin.probeMetadata) {
    const probeOptions = { ...records, filename, signal: context.signal, budget, limits: budget.limits, checkpoint: () => yieldTurn(context.signal) };
    const flac = await probeOggFlacSource(source, probeOptions);
    if (flac) return flac;
    const ogg = await probeStoredOgg(source, context, budget, retain);
    if (records.oggRecords && ogg.first.codec === "opus") {
      const opus = await probeOggOpusRecords(source, ogg.index, probeOptions);
      if (opus) return opus;
    }
    return onAudio ? { oggRows: ogg.rows } : probeOggStreamMetadata(ogg.first, source.size, probeOptions);
  }
  // Ordinary FLAC audio rows need STREAMINFO and retained tags, not a frame scan.
  if (onAudio && plugin.formatName === "flac" && await canProbeFlacAudio(source, context.signal, budget)) {
    const tags = new FlacTags(source, context, { flac: true });
    retain(tags.close);
    try {
      const audio = await probeFlacSource(source, { signal: context.signal, onComment: async span => {
        budget.checkCpu();
        try { await tags.add(span); } catch (error) { sourceFailed = true; throw error; }
      } });
      if (audio.duration > 0 && Number.isFinite(audio.duration) && !tags.requiresMediaProbe) {
        budget.checkCpu(); budget.checkStreams(audio.streams.length);
        onAudio(audio, input.size, tags);
        return { streams: [], chapters: [] };
      }
    } catch (error) {
      context.signal.throwIfAborted();
      if (sourceFailed || error instanceof MediaLimitExceededError) throw error;
      // Strict validation failures retain the media parser's fallback semantics.
    }
    await tags.close();
  }
  // Ordinary MP3 audio rows need only the strict header scan below.
  const mediaOptions = { ...records, filename, seekable: !isStdin(filename) && !filename.startsWith("data:"), signal: context.signal, budget, limits: budget.limits };
  let result: MediaProbeSourceRecords | undefined;
  if (!onAudio || plugin.formatName !== "mp3") {
    result = await (plugin.probeRecords ?? plugin.probeMetadata)!.call(plugin, source, mediaOptions);
    if (result.close) retain(result.close.bind(result));
  }
  if (records.findStreamInfo && (onAudio && ["wav", "flac", "mp3"].includes(plugin.formatName) || plugin.formatName === "wav" && Object.keys(result?.format?.tags ?? {}).length > 0 || plugin.formatName === "flac" || plugin.formatName === "mp3") && !(plugin.formatName === "wav" && result?.format?.tags?.time_reference !== undefined)) {
    const initialTags = plugin.formatName === "flac" ? new FlacTags(source, context, { flac: true }) : new SourceAudioTags(source, context);
    retain(initialTags.close);
    let checkpoints = 0, hasReplayGain = false, hasPictures = false;
    try {
      const audio: Parameters<AudioProbeReady>[0] = initialTags instanceof FlacTags
        ? await probeFlacSource(source, { signal: context.signal, onComment: async span => {
          try { await initialTags.add(span); } catch (error) { sourceFailed = true; throw error; }
        } })
        : plugin.formatName === "mp3" ? await probeMp3Source(source, { signal: context.signal, onPicture: async () => { hasPictures = true; }, checkpoint: async () => { budget.checkCpu(); if (++checkpoints % 256 === 0) await yieldTurn(context.signal); }, onTag: async span => {
          // Literal MP3 tags come from ID3v1; leading ID3v2 tags are source spans.
          if (!mediaOptions.seekable && "value" in span) return;
          if (["replaygain_track_gain", "replaygain_album_gain"].includes(span.key.toLowerCase())) hasReplayGain = true;
          try { await initialTags.add(span); } catch (error) { sourceFailed = true; throw error; }
        } })
        : await probeWavSource(source, { seekable: mediaOptions.seekable, signal: context.signal, onTag: async span => {
          // Keep tag presence and spelling without reading unselected INFO text.
          if (!("encoding" in span) && records.readWavInfoValue?.(span.key) === false) span = { ...span, length: 0 };
          try { await initialTags.add(span); } catch (error) { sourceFailed = true; throw error; }
        } });
      if (!result) {
        if (onAudio && !hasReplayGain && !hasPictures) {
          budget.checkCpu(); budget.checkStreams(audio.streams.length);
          onAudio(audio, input.size, initialTags);
          return { streams: [], chapters: [] };
        }
        // Replay Gain side data requires the media writer's stream schema.
        result = await (plugin.probeRecords ?? plugin.probeMetadata)!.call(plugin, source, mediaOptions);
        if (result.close) retain(result.close.bind(result));
      }
      if (plugin.formatName === "mp3" && Array.isArray(result.streams)) {
        const bitrate = mp3HeaderBitrate(audio.nodes?.find(node => node.type === "MPEG")?.fields, audio.streams[0]!.sampleRate);
        if (bitrate !== undefined) result = { ...result,
          streams: result.streams.map(stream => stream.codec_name === "mp3" ? { ...stream, bit_rate: String(Math.round(bitrate)) } : stream) };
      }
      if (plugin.formatName === "mp3" && audio.streams[0]?.tags && Array.isArray(result.streams)) result = { ...result,
        streams: result.streams.map(stream => stream.codec_name === "mp3"
          ? { ...stream, tags: { ...stream.tags, ...audio.streams[0]!.tags } } : stream) };
      if (hasReplayGain && Array.isArray(result.streams)) result = { ...result,
        streams: result.streams.map(stream => ({ ...stream,
          side_data_list: [...stream.side_data_list ?? [], { side_data_type: "Replay Gain" }] })) };
      let tags = initialTags;
      if (tags instanceof FlacTags && tags.count === 0 && id3HeaderSize(await source.read(0, Math.min(10, source.size)))) {
        const id3Tags = new SourceAudioTags(source, context);
        retain(id3Tags.close);
        await probeId3Source(source, { signal: context.signal, onTag: span => id3Tags.add(span) });
        tags = id3Tags;
      }
      if (!onAudio || Array.isArray(result.streams) && result.streams.some(stream => stream.codec_type !== "audio" || stream.side_data_list?.length)) {
        const formatTags: Record<string, MediaProbeText> = {};
        for await (const entry of tags.entries()) {
          let key = "";
          if (typeof entry.key === "string") key = entry.key;
          else for await (const part of entry.key()) key += part;
          Object.defineProperty(formatTags, key, { value: { kind: "text", chunks: entry.text }, enumerable: true });
        }
        return { ...result, format: { ...result.format!, tags: formatTags }, packetSource: source };
      }
      onAudio(audio, input.size, tags);
    } catch (error) {
      context.signal.throwIfAborted();
      if (sourceFailed || error instanceof MediaLimitExceededError) throw error;
      // Match the byte path: invalid strict audio structures retain the media schema.
    }
  }
  if (!result) {
    result = await (plugin.probeRecords ?? plugin.probeMetadata)!.call(plugin, source, mediaOptions);
    if (result.close) retain(result.close.bind(result));
  }
  return { ...result, ...(["wav", "w64", "mp3", "flac", "caf"].includes(plugin.formatName) ? { packetSource: source } : {}) };
}

async function probeRetainedMetadata(context: CommandContext, plugins: readonly MediaAstPlugin[], path: string, filename: string, budget: MediaBudgetTracker, records: { readWavInfoValue?: ((key: string) => boolean) | undefined; oggRecords?: boolean; findStreamInfo: boolean; showPackets: boolean; showFrames: boolean; ignoreLength: boolean; maxSize?: number | undefined; mp4Records?: { packets: boolean; frames: boolean; metadata: boolean; advancedEditList: boolean; ignoreEditList: boolean; useTfdt: boolean; exportXmp: boolean } }, onAudio: AudioProbeReady | undefined, retain: (close: () => Promise<void>) => void, detect = false): Promise<{ result: SourceProbe | undefined; source: MediaProbeSource } | undefined> {
  if (!plugins.length || isNetworkInput(path)) return undefined;
  const input = resolveInputPath(context.cwd, path);
  path = input.path;
  context.signal.throwIfAborted();
  const handle = await openFuseFile(context.fs,path,{flag:"r",signal:context.signal});
  retain(handle.release);
  context.signal.throwIfAborted();
  const stat = await context.fs.getattr(handle.ino,handle.fh,{signal:context.signal});
  context.signal.throwIfAborted();
  let info;
  try { info = await context.fs.fileInfo?.(handle.ino, handle.fh, { signal: context.signal }); }
  catch (error) {
    context.signal.throwIfAborted();
    if (!isFsError(error, "ENOTSUP")) throw error;
    await handle.release();
    return undefined;
  }
  context.signal.throwIfAborted();
  if (info?.seekable === false) { await handle.release(); return undefined; }
  if (stat.size<0n || stat.size>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid media source size");
  const start = input.start ?? 0;
  const size = Math.max(0, Math.min(Number(stat.size), input.endExclusive ?? Number(stat.size)) - start);
  context.inputBudget?.check(size);
  budget.checkInputBytes(size);
  let retainedBytes = 0;
  retain(async () => {
    budget.releaseMemory(retainedBytes);
    retainedBytes = 0;
  });
  const source: MediaProbeSource = { size,
    async read(offset, length) {
      context.signal.throwIfAborted();
      const capacity = Math.max(0, Math.min(length, size - offset));
      let reserved = capacity;
      try {
        // Returned views borrow this copy until the retained input closes.
        budget.allocateMemory(capacity);
        const bytes = new Uint8Array(capacity);
        let filled = 0;
        while (filled < bytes.length) {
          context.signal.throwIfAborted();
          const requested = bytes.length - filled;
          try {
            // The filesystem result coexists with the destination while copying.
            budget.allocateMemory(requested);
            const chunk = await context.fs.read(handle.ino, handle.fh, BigInt(start + offset + filled), requested, { signal: context.signal });
            context.signal.throwIfAborted();
            if (!(chunk instanceof Uint8Array) || chunk.length > requested) throw new Error("Invalid media source read");
            if (!chunk.length) break;
            bytes.set(chunk, filled); filled += chunk.length;
          } finally { budget.releaseMemory(requested); }
        }
        retainedBytes += capacity;
        reserved = 0;
        return bytes.subarray(0, filled);
      } finally { budget.releaseMemory(reserved); }
    }
  };
  let plugin = plugins[0];
  if (detect) {
    let header = await source.read(0, Math.min(12, size));
    const prefix = id3HeaderSize(header);
    if (prefix) header = await source.read(prefix, Math.min(12, size - prefix));
    context.signal.throwIfAborted();
    plugin = plugins.find(candidate => candidate.detect(header, filename));
  }
  if (plugin?.id === "amr" && !plugin.probeRecords && !plugin.probeMetadata) {
    const result = await probeAmrHeader({ size, async read(offset, length) {
      return context.fs.read(handle.ino, handle.fh, BigInt(start + offset), length, { signal: context.signal });
    } }, budget, context.signal);
    if (!result) throw new Error("Invalid AMR header");
    return { result, source };
  }
  const result = await probeSourceMetadata(context, plugin ? [plugin] : [], source, filename, budget, records, onAudio, retain);
  context.signal.throwIfAborted();
  return { result, source };
}

async function probeStreamMetadata(context: CommandContext, plugin: MediaAstPlugin, filename: string, budget: MediaBudgetTracker, records: { oggRecords?: boolean; findStreamInfo: boolean; showPackets: boolean; showFrames: boolean; ignoreLength: boolean; maxSize?: number | undefined; mp4Records?: { packets: boolean; frames: boolean; metadata: boolean; advancedEditList: boolean; ignoreEditList: boolean; useTfdt: boolean; exportXmp: boolean } }): Promise<MediaProbeRecords | undefined> {
  if (!plugin.canDemux || plugin.probeRecords || !plugin.probeMetadataStream) return undefined;
  context.signal.throwIfAborted();
  const source = await openProbeStream(context, isStdin(filename) ? undefined : filename);
  if (!source) return undefined;
  async function* admitted(source: AsyncIterable<Uint8Array>) {
    let total = 0;
    for await (const chunk of source) {
      context.signal.throwIfAborted();
      total += chunk.byteLength;
      context.inputBudget?.check(total);
      budget.checkInputBytes(total);
      yield chunk;
    }
    context.signal.throwIfAborted();
  }
  const result = await plugin.probeMetadataStream(admitted(source), { ...records, filename, seekable: !isStdin(filename), signal: context.signal, budget, limits: budget.limits });
  context.signal.throwIfAborted();
  return result;
}

export function createFfprobeCommand(options: MediaCommandsOptions = {}): CommandDefinition {
  const limits = resolveFfprobeLimits(options.limits);
  const astPlugins = options.asts ?? getDefaultMediaRegistry().astPlugins;
  const registry = options.asts ? createMediaAstRegistry(astPlugins) : getDefaultMediaRegistry().registry;

  return {
    name: "ffprobe",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Multimedia stream analyzer powered by pluggable ASTs",
    async execute(context: CommandContext) {
      { const gc = (globalThis as { gc?: () => void }).gc; if (typeof gc === "function") { gc(); gc(); } }
      let parentFailed = false, parentFailure: unknown;
      let maxAlloc: number | undefined;
      const budget = new class extends MediaBudgetTracker {
        override allocateMemory(bytes: number): void {
          if (parentFailed) throw parentFailure;
          if (maxAlloc !== undefined && bytes > maxAlloc) throw new Error(`-max_alloc exceeded: ${bytes} > ${maxAlloc}`);
          super.allocateMemory(bytes);
        }
        override checkCpu(): void {
          if (parentFailed) throw parentFailure;
          try { context.checkBudget?.(); }
          catch (reason) { parentFailed = true; parentFailure = reason; throw reason; }
          super.checkCpu();
        }
      }(limits);
      budget.checkCpu();
      let diagnosticBytes = 0;
      const checkOutput = (total: number) => { budget.checkCpu(); budget.checkOutputBytes(diagnosticBytes + total); };
      const readInput = createInputReader(context, budget);
      const argsObj = getCommandArguments(context);
      const args = argsObj.args;
      let log = { level: 32, showLevel: false, explicit: false };

      if (args.length === 0) {
        await writeBytes(
          context.stderr,
          encodeUtf8("Simple multimedia streams analyzer\nusage: ffprobe [OPTIONS] INPUT_FILE\n"),
          context.signal
        );
        return { exitCode: 1 };
      }

      const retained: (() => Promise<void>)[] = [];
      const retain = (close: () => Promise<void>) => { retained.push(close); };
      const closeInputs = async () => {
        let failure: unknown, failed = false;
        while (retained.length) { try { await retained.pop()!(); } catch (error) { if (!failed) { failed = true; failure = error; } } }
        readInput.dispose();
        if (failed) throw failure;
      };
      let storedTags: StoredAudioTags | undefined;
      let parsed: ReturnType<typeof parseProbeArguments> | undefined;
      let publishing = false, detectionFailed = false;
      try {
        log = parseProbeLogOptions(args);
        for (let i = 0; i < args.length; i++) {
          const arg = args[i]!;
          if (
            arg === "-L" ||
            arg === "-buildconf" ||
            arg === "-hwaccels" ||
            arg === "-version" ||
            arg === "--version" ||
            arg === "-h" ||
            arg === "-?" ||
            arg === "-help" ||
            arg === "--help" ||
            arg === "-formats" ||
            arg === "-devices" ||
            arg === "-colors" ||
            arg === "-dispositions" ||
            arg === "-layouts" ||
            arg === "-demuxers" ||
            arg === "-muxers" ||
            arg === "-codecs" ||
            arg === "-decoders" ||
            arg === "-encoders" ||
            arg === "-protocols" ||
            arg === "-filters" ||
            arg === "-bsfs"
          ) {
            const output = formatIntrospectionOutput(arg, astPlugins, "ffprobe", args[i + 1]);
            // UTF-8 needs at most three bytes per UTF-16 code unit.
            const memoryBytes = output.length * 3;
            budget.allocateMemory(memoryBytes);
            let release: (() => void) | undefined;
            try {
              try { release = context.memoryBudget?.reserve(memoryBytes); }
              catch (reason) { parentFailed = true; parentFailure = reason; throw reason; }
              const bytes = encodeUtf8(output);
              checkOutput(bytes.byteLength);
              await writeBytes(context.stdout, bytes, context.signal);
              return { exitCode: 0 };
            } finally {
              budget.releaseMemory(memoryBytes);
              release?.();
            }
          }
        }

        parsed = parseProbeArguments(args);
        if (log.explicit && log.level >= 32 && !parsed.hideBanner) {
          const bytes = encodeUtf8(`${log.showLevel ? "[info] " : ""}ffprobe version ${programVersion.version} ${programVersion.copyright}\n`);
          checkOutput(bytes.byteLength);
          diagnosticBytes = bytes.byteLength;
          await writeBytes(context.stderr, bytes, context.signal);
          context.signal.throwIfAborted();
        }
        maxAlloc = parsed.maxAlloc;
        if (parsed.missingInput) throw new Error("must specify an input file");
        if (parsed.listSinks) {
          context.signal.throwIfAborted();
          budget.checkCpu();
          return { exitCode: 0 };
        }
        if (parsed.showSections) {
          await writeProbeOutput(context, formatProbeSections(), checkOutput, async () => { publishing = true; }, parsed.outputTarget, budget);
          options.onMetrics?.(budget.getStats());
          return { exitCode: 0 };
        }
        const { findStreamInfo, ignoreLoop, printFormat, showFormat, showStreams, showPackets: requestedPackets, showData, showDataHash, showFrames: requestedFrames, showChapters, showPrograms,
          selectStreams, showEntries, countFrames, countPackets, useTfdt, exportXmp, ignoreLength, maxSize, explicitFormat, inputTarget, readIntervals, allowedExtensions, videoSize, pixelFormat, frameRate, tsFromFile, startNumber, startNumberRange, patternType, loop, exportPathMetadata, segmentTimeMetadata, safe } = parsed;
        const validation = new StringValidation(printFormat, budget);
        if (!inputTarget) {
          await writeProbeOutput(context, formatFfprobeSourceChunks({ streams: [], chapters: [] }, parsed, undefined, context.signal, validation, budget),
            checkOutput, async () => { publishing = true; }, parsed.outputTarget, budget);
          options.onMetrics?.(budget.getStats());
          return { exitCode: 0 };
        }
        const showFrames = requestedFrames || !!readIntervals && countFrames;
        const showPackets = requestedPackets || !!readIntervals && (countPackets || showFrames);
        const oggRecords = showPackets || showFrames || countPackets || countFrames;
        const inlineInput = inputTarget.startsWith("data:");
        const entryFilter = parseEntryFilter(showEntries);
        const formatFields = entryFilter.get("format");
        if (parsed.printFilename !== undefined && (showFormat || includesEntries(entryFilter, "format")) &&
            (formatFields == null || formatFields.has("filename")) && !await validation.accepts(parsed.printFilename))
          throw new Error("Invalid UTF-8 sequence found in replacement filename");
        const mp4Records = !options.asts ? { advancedEditList: parsed.advancedEditList, ignoreEditList: parsed.ignoreEditList, useTfdt, exportXmp, packets: showPackets, frames: showFrames,
          metadata: !!readIntervals || !!selectStreams || !(showPackets || showFrames) || showStreams || showFormat || showChapters || countFrames || countPackets || showPrograms || parsed.showStreamGroups || ["streams", "format", "chapters", "programs", "stream_groups"].some(section => includesEntries(entryFilter, section)) } : undefined;
        const nistMetadata = !options.asts && (!explicitFormat || explicitFormat === "nistsphere") && !inlineInput && !isStdin(inputTarget) && !showPackets && !showFrames && !countPackets && !countFrames && !showData && !showDataHash
          ? registry.findByFormatName("nistsphere") : undefined;
        const packetPlugins = mp4Records ? [registry.findByFormatName("mp4"), registry.findByFormatName("mov")] : [];
        let audioInput: AudioProbeInput | undefined;
        let intervalVideo: { time_base: string; format_name: string } | undefined;
        let intervalPcm: { sampleRate: number; blockAlign: number } | undefined;
        let automaticAudio = findStreamInfo && !options.asts && (!explicitFormat || explicitFormat === "ogg") && !showPackets && !showFrames && !showChapters && !showPrograms && !countFrames && !countPackets;
        if (automaticAudio) { try { parseAudioArguments(args); } catch { automaticAudio = false; } }
        const automaticPlugins = !explicitFormat
          ? astPlugins.filter(plugin => plugin.canDemux && (packetPlugins.includes(plugin) || plugin.probeRecords || plugin.probeMetadata || !options.asts && plugin === registry.findByFormatName("ogg")) && (!automaticAudio || ["wav", "flac", "mp3", "ogg", "caf"].some(format => plugin === registry.findByFormatName(format)))) : [];
        const explicitPlugin = explicitFormat ? registry.findByFormatName(explicitFormat) : undefined;
        const audioHeaderOnly = !options.asts && !inlineInput && !isStdin(inputTarget) && !showStreams && !showFormat && !showChapters && !showPrograms && !parsed.showStreamGroups &&
          !showPackets && !showFrames && !countPackets && !countFrames && !showData && !showDataHash && !readIntervals && !selectStreams &&
          !!entryFilter.get("stream")?.size && [...entryFilter].every(([section, fields]) =>
            ["stream", "program_stream", "stream_group_stream"].includes(section) && fields !== null &&
            [...fields].every(field => field === "sample_rate" || field === "channels"));
        const auHeaderPlugin = audioHeaderOnly ? registry.findByFormatName("au") : undefined;
        const aiffFieldsPlugin = audioHeaderOnly && findStreamInfo ? registry.findByFormatName("aiff") : undefined;
        const ircamHeaderPlugin = !options.asts && !inlineInput && !isStdin(inputTarget) && findStreamInfo &&
          !showStreams && !showFormat && !showChapters && !showPrograms && !parsed.showStreamGroups &&
          !showPackets && !showFrames && !countPackets && !countFrames && !showData && !showDataHash && !readIntervals && !selectStreams &&
          !!entryFilter.get("stream")?.size && [...entryFilter].every(([section, fields]) =>
            ["stream", "program_stream", "stream_group_stream"].includes(section) && fields !== null &&
            [...fields].every(field => ["sample_rate", "channels", "codec_name", "duration_ts"].includes(field)))
          ? registry.findByFormatName("ircam") : undefined;
        const amrHeaderPlugin = !options.asts && !inlineInput && !isStdin(inputTarget) &&
          !showStreams && !showFormat && !showChapters && !showPrograms && !parsed.showStreamGroups &&
          !showPackets && !showFrames && !countPackets && !countFrames && !showData && !showDataHash && !readIntervals && !selectStreams &&
          !!entryFilter.get("stream")?.size && [...entryFilter].every(([section, fields]) =>
            ["stream", "program_stream", "stream_group_stream"].includes(section) && fields !== null &&
            [...fields].every(field => ["sample_rate", "channels", "codec_name"].includes(field)))
          ? registry.findByFormatName("amr") : undefined;
        const retainedPlugins = explicitPlugin
          ? (explicitPlugin.canDemux && (explicitPlugin === nistMetadata || explicitPlugin === amrHeaderPlugin || explicitPlugin === ircamHeaderPlugin || explicitPlugin === auHeaderPlugin || explicitPlugin === aiffFieldsPlugin || packetPlugins.includes(explicitPlugin) || explicitPlugin.probeRecords || explicitPlugin.probeMetadata || !options.asts && explicitPlugin === registry.findByFormatName("ogg")) ? [explicitPlugin] : [])
          : [...automaticPlugins, ...(amrHeaderPlugin ? [amrHeaderPlugin] : []), ...(nistMetadata ? [nistMetadata] : []), ...(ircamHeaderPlugin ? [ircamHeaderPlugin] : []), ...(auHeaderPlugin ? [auHeaderPlugin] : []), ...(aiffFieldsPlugin ? [aiffFieldsPlugin] : [])];
        const imagePlugin = explicitFormat ? explicitPlugin : registry.findByFilename(inputTarget);
        const imageSequence = !inlineInput && imagePlugin?.id === "image2" && !isStdin(inputTarget) && (loop || patternType === "glob" || tsFromFile !== 0 || patternType !== "none" && imageSequenceFilename(inputTarget, 0) !== undefined);
        if (explicitFormat === "lavfi") {
          if (options.features?.lavfiSources === false) throw new Error("lavfi sources are disabled");
          if (showData || showDataHash) throw new Error("Unsupported lavfi packet data inspection");
        }
        let probeResult: SourceProbe | undefined = explicitFormat === "lavfi"
          ? probeLavfi(inputTarget, budget, context.signal, !!countFrames || !!countPackets)
          : imageSequence
          ? await probeImageSequence(inputTarget, imagePlugin, readInput, budget, context.signal, frameRate, startNumber, startNumberRange, showPackets, showFrames, exportPathMetadata, tsFromFile,
            async filename => (await statFusePath(context.fs,resolvePath(context.cwd, filename), { signal: context.signal })).mtimeNs ?? 0n,
            patternType === "glob" ? imageGlobPaths(context, inputTarget, budget) : undefined, patternType !== "none", loop && (showPackets || showFrames || countPackets || countFrames), readIntervals)
          : !options.asts && !ignoreLoop && (!explicitFormat || explicitFormat === "gif")
          ? await probeGifLoops(context, inputTarget, budget, { showPackets, showFrames, countPackets, countFrames }, retain)
          : undefined;
        const concatProtocol = inputTarget.startsWith("concat:") || inputTarget.startsWith("concatf:");
        let replay: AsyncIterable<Uint8Array> | undefined;
        const formatTags = entryFilter.get("format_tags");
        const readWavInfoValue = showFormat || log.explicit && log.level >= 32 ? undefined : (key: string) => formatTags !== undefined
          ? formatTags === null || formatTags.has(key.toLowerCase())
          : formatFields === null || !!formatFields?.has("tags");
        const retainedProbe = !probeResult && !inlineInput && !concatProtocol && retainedPlugins.length && !isStdin(inputTarget)
          ? await probeRetainedMetadata(context, retainedPlugins, inputTarget, inputTarget, budget, { readWavInfoValue, oggRecords, findStreamInfo, showPackets, showFrames, ignoreLength, maxSize, ...(mp4Records ? { mp4Records } : {}) }, automaticAudio ? (audio, size, tags) => { audioInput = { audio, size, args }; storedTags = tags; } : undefined, retain, !explicitPlugin)
          : undefined;
        if (retainedProbe) {
          probeResult = retainedProbe.result;
          if (!probeResult) replay = (async function* () {
            const source = retainedProbe.source;
            for (let offset = 0; offset < source.size; offset += 16384) {
              context.signal.throwIfAborted();
              yield await source.read(offset, Math.min(16384, source.size - offset));
            }
          })();
        }
        if (!probeResult && !replay && !inlineInput && !concatProtocol && explicitPlugin && explicitPlugin.formatName !== "mp3" && !(validation.requested && ["wav", "flac"].includes(explicitPlugin.formatName)) && !showData && !showDataHash)
          probeResult = await probeStreamMetadata(context, explicitPlugin, inputTarget, budget, { oggRecords, findStreamInfo, showPackets, showFrames, ignoreLength, maxSize });
        const streamPlugins = explicitPlugin ? retainedPlugins.filter(plugin => plugin !== nistMetadata && plugin !== amrHeaderPlugin && plugin !== ircamHeaderPlugin && plugin !== auHeaderPlugin && plugin !== aiffFieldsPlugin) : automaticPlugins;
        if (!probeResult && !replay && !inlineInput && !concatProtocol && streamPlugins.length) {
          const source = await openProbeStream(context, isStdin(inputTarget) ? undefined : inputTarget);
          if (source) {
            const sniffed = await sniffMediaStream(source, context.signal, total => {
              context.inputBudget?.check(total); budget.checkInputBytes(total);
            });
            retain(sniffed.close);
            const automaticPlugin = explicitPlugin ?? streamPlugins.find(plugin => plugin.detect(sniffed.prefix, inputTarget));
            if (id3HeaderSize(sniffed.prefix) && (!explicitPlugin || explicitPlugin.formatName === "mp3")) {
              probeResult = await withStagedProbeSource(context, sniffed.stream, async source => {
                const result = await probeSourceMetadata(context, streamPlugins, source, inputTarget, budget,
                  { oggRecords, findStreamInfo, showPackets, showFrames, ignoreLength, maxSize, ...(mp4Records ? { mp4Records } : {}) },
                  automaticAudio ? (audio, size, tags) => { audioInput = { audio, size, args }; storedTags = tags; } : undefined, retain, !explicitPlugin);
                if (!result) replay = (async function* () {
                  for (let offset = 0; offset < source.size; offset += 16384) {
                    context.signal.throwIfAborted();
                    yield await source.read(offset, Math.min(16384, source.size - offset));
                  }
                })();
                return result;
              }, retain);
            } else if (automaticPlugin) {
              if (!showData && !showDataHash && !automaticAudio && !(validation.requested && ["wav", "flac", "mp3"].includes(automaticPlugin.formatName)) && !automaticPlugin.probeRecords && automaticPlugin.probeMetadataStream) {
                // Sniff replay already admits each source chunk exactly once.
                probeResult = await automaticPlugin.probeMetadataStream(sniffed.stream, {
                  showPackets, showFrames, ignoreLength, maxSize, filename: inputTarget, seekable: !isStdin(inputTarget), signal: context.signal, budget, limits: budget.limits
                });
                context.signal.throwIfAborted();
              } else {
                probeResult = await withStagedProbeSource(context, sniffed.stream, source => probeSourceMetadata(context, [automaticPlugin], source, inputTarget, budget, { oggRecords, findStreamInfo, showPackets, showFrames, ignoreLength, maxSize, ...(mp4Records ? { mp4Records } : {}) }, automaticAudio ? (audio, size, tags) => { audioInput = { audio, size, args }; storedTags = tags; } : undefined, retain), retain);
              }
            } else replay = sniffed.stream;
          }
        }
        if (!probeResult && explicitFormat === "rawvideo") {
          const bytes = await readInput(inputTarget);
          const raw = probeRawVideo(bytes, inputTarget, videoSize, pixelFormat, frameRate, budget);
          intervalVideo = { time_base: raw.streams[0]!.time_base, format_name: raw.format.format_name };
          probeResult = { ...raw,
            packetSource: { size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } } };
        }
        if (!probeResult) {
          const bytes = await readInput(inputTarget, replay, replay !== undefined);

          const concatSignature = "ffconcat version 1.0";
          const concat = explicitFormat === "concat" || !explicitFormat && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, concatSignature.length)) === concatSignature;
          if (concat) {
            if (isNetworkInput(inputTarget)) throw new Error("Remote concat manifests are not supported");
            probeResult = await probeConcat(bytes, inputTarget, context.cwd, registry, readInput, budget, safe, segmentTimeMetadata, showPackets || countPackets, showFrames || countFrames);
          } else {
            const plugin = registry.detect(bytes, inputTarget, explicitFormat === "image2pipe" ? "image2" : explicitFormat);
            if (!plugin || !plugin.canDemux) {
              detectionFailed = !explicitFormat;
              throw new Error(explicitFormat
                ? `Unknown input format: '${explicitFormat}' (AST not registered)`
                : `${inputTarget}: Invalid data found when processing input or format AST not registered`);
            }

            if (validation.requested && ["wav", "flac", "mp3"].includes(plugin.formatName) && (plugin.probeRecords || plugin.probeMetadata)) {
              probeResult = await probeSourceMetadata(context, [plugin], { size: bytes.length,
                async read(offset, length) { return bytes.subarray(offset, offset + length); }
              }, inputTarget, budget, { oggRecords, findStreamInfo, showPackets, showFrames, ignoreLength, maxSize },
              automaticAudio ? (audio, size, tags) => { audioInput = { audio, size, args }; storedTags = tags; } : undefined, retain);
            }
            if (!probeResult) {
              const resolveResource = await loadManifestResources(plugin, bytes, inputTarget, context.cwd, readInput, budget, allowedExtensions);
              const probeOptions = {
                useTfdt, exportXmp, ignoreLength, maxSize, seekable: !isStdin(inputTarget) && !inlineInput,
                resolveResource,
                filename: inputTarget,
                limits: options.limits,
                budget,
                showPackets: showPackets || countPackets,
                showFrames: showFrames || countFrames
              };
              const imagePipe = plugin.id === "image2" && explicitFormat !== "image2";
              let probe = imagePipe ? probeImagePipe(bytes, plugin, probeOptions, budget, frameRate) : plugin.probe(bytes, probeOptions);
              if (!imagePipe && plugin.id === "image2" && frameRate !== undefined) probe = applyImageFrameRate(probe, frameRate);
              const stream = probe.streams[0];
              if (plugin.id === "y4m" && stream?.time_base)
                intervalVideo = { time_base: stream.time_base, format_name: plugin.formatName };
              if ((!explicitFormat || explicitFormat === "bmp_pipe") && plugin.id === "image2" && stream && isImagePipe(stream.codec_name, bytes)) {
                const name = stream.codec_name === "mjpeg" ? "jpeg" : stream.codec_name;
                // Single-image metadata probes have no retained packet offset.
                probe = { ...probe, frames: probe.frames?.map(frame => ({ ...frame, pkt_pos: frame.pkt_pos ?? "0" })),
                  format: { ...probe.format, format_name: `${name}_pipe`, format_long_name: `piped ${name} sequence` } };
              }
              if (readIntervals && stream?.codec_name?.startsWith("pcm_") && stream.bits_per_sample && stream.channels &&
                  (["aiff", "au", "sln", "ircam", "nistsphere"].includes(plugin.id) || plugin.formatName === stream.codec_name.slice(4))) {
                intervalPcm = { sampleRate: Number(stream.sample_rate), blockAlign: stream.channels * stream.bits_per_sample / 8 };
              }
              probeResult = exportPathMetadata && plugin.id === "image2" && !isStdin(inputTarget)
                ? { ...probe, packets: probe.packets?.map(packet => ({ ...packet, ...imagePathMetadata(inputTarget) })) } : probe;
              if ((showData || showDataHash) && ["wav", "w64", "mp3", "flac", "mp4", "mov", "aiff", "au", "caf", "voc", "ircam", "nistsphere", "amr"].includes(plugin.id)) probeResult = { ...probeResult, packetSource: { size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } } };
              if (findStreamInfo && !options.asts && (!explicitFormat || explicitFormat === "mp3")) audioInput = { bytes, args };
            }
          }
        }

        // Admit the complete stream count before selection or output staging. The
        // format already owns this count, including one-shot metadata sources.
        if ("format" in probeResult && probeResult.format) budget.checkStreams(probeResult.format.nb_streams);

        if (log.explicit && log.level >= 32 && "format" in probeResult && probeResult.format?.format_name === "wav"
            && Array.isArray(probeResult.streams)) {
          let summaryBytes = 0;
          await writeProbeOutput({ ...context, stdout: context.stderr },
            wavInputSummary(probeResult, inputTarget, log.showLevel ? "[info] " : "", context.signal, storedTags),
            total => { checkOutput(total); summaryBytes = total; }, undefined, undefined, budget);
          diagnosticBytes += summaryBytes;
          context.signal.throwIfAborted();
        }

        if (readIntervals && "packets" in probeResult && probeResult.packets) {
          let streams = probeResult.streams;
          if (imageSequence && tsFromFile === 0 && Array.isArray(streams) && streams[0]?.time_base)
            intervalVideo = { time_base: streams[0].time_base, format_name: "image2" };
          const selected = selectStreams ? new Set<number>() : undefined;
          if (selected) {
            const matchesStream = createStreamSelector(selectStreams, probeResult.programs);
            const metadata: MediaProbeSourceStream[] = [];
            for await (const stream of streams) {
              context.signal.throwIfAborted(); budget.checkCpu(); budget.checkStreams(metadata.length + 1);
              metadata.push(stream);
              const selection = matchesStream(stream);
              if (typeof selection === "boolean" ? selection
                : await probeTextEquals(selection.text, selection.equals, context.signal, budget)) selected.add(stream.index);
            }
            // Metadata sources may be one-shot; replay them for stream output and counts.
            streams = metadata;
          }
          // These PCM demuxers emit one frame per packet in source order. A
          // forward packet prefix needs no descriptors from the remaining audio.
          const interval = readIntervals[0]!;
          const prefixPackets = !options.asts && !selectStreams && !showStreams && !countPackets && !countFrames &&
            readIntervals.length === 1 && interval.start === undefined && interval.packets &&
            ["wav", "ircam", "nistsphere"].includes(probeResult.format?.format_name ?? "") &&
            Array.isArray(streams) && streams.length === 1 && streams[0]!.codec_name?.startsWith("pcm_")
            ? interval.end : undefined;
          const selection = await readPacketIntervals(probeResult.packets, readIntervals, context, budget, retain, probeResult.format?.start_time, selected, intervalPcm, showFrames && "frames" in probeResult ? probeResult.frames : undefined, intervalVideo, prefixPackets);
          probeResult = { ...probeResult, packets: selection.packets, ...(showFrames ? { frames: selection.frames } : {}), streams: { async *[Symbol.asyncIterator]() {
            for await (const stream of streams) yield { ...stream, nb_read_packets: String(selection.counts.get(stream.index) ?? 0),
              ...(showFrames ? { nb_read_frames: String(selection.frameCounts.get(stream.index) ?? 0) } : {}) };
          } } };
        }

        const formatted = "oggRows" in probeResult
          ? formatTaggedRows(probeResult.oggRows(args), args, validation, budget)
          : storedTags && audioInput && "audio" in audioInput
          ? formatTaggedAudio(audioInput.audio, audioInput.size, audioInput.args, storedTags, validation, budget)
          : formatFfprobeSourceChunks(probeResult, parsed, audioInput, context.signal, validation, budget);

        await writeProbeOutput(context, formatted, checkOutput, async () => {
          await closeInputs();
          publishing = true;
        }, parsed.outputTarget, budget);
        options.onMetrics?.(budget.getStats());
        if (validation.failed && log.level >= 16) await writeBytes(context.stderr, encodeUtf8(`${log.showLevel ? "[error] " : ""}ffprobe: Invalid UTF-8 sequence found in metadata string\n`), context.signal);
        return { exitCode: validation.failed ? 1 : 0 };
      } catch (err) {
        try { await closeInputs(); } catch { /* Preserve the primary failure. */ }
        if (parentFailed) throw parentFailure;
        rethrowRuntimeError(context, err);
        let failure = err;
        if (parsed && (parsed.showError || detectionFailed || parsed.missingInput ||
            parseWriterOptions(parsed.printFormat).format === "ini" && isFsError(err, "ENOENT")) &&
            !publishing && !(err instanceof MediaLimitExceededError)) {
          try {
            await writeProbeOutput(context, formatFfprobeSourceChunks({
              streams: [], chapters: [], ...(parsed.showError && !parsed.missingInput ? { error: isFsError(err, "ENOENT")
                ? { code: -2, string: "No such file or directory" }
                : { code: -1094995529, string: "Invalid data found when processing input" } } : {})
            }, { ...parsed, showFormat: false, showStreams: false, showPackets: false, showFrames: false,
              showChapters: false, showPrograms: false, showStreamGroups: false, showEntries: undefined }, undefined, context.signal),
            checkOutput, undefined, parsed.outputTarget, budget);
          } catch (outputError) {
            if (parentFailed) throw parentFailure;
            rethrowRuntimeError(context, outputError);
            failure = outputError;
          }
        }
        const msg = failure instanceof Error ? failure.message : String(failure);
        if (log.level >= 16)
          await writeBytes(context.stderr, encodeUtf8(`${log.showLevel ? "[error] " : ""}ffprobe: ${msg}\n`), context.signal);
        return { exitCode: 1 };
      }
    }
  };
}


export function evalSyncFfprobe(
  inBytes: Uint8Array | undefined,
  args: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
): string | undefined {
  if (args.length === 0 || args.includes("-read_intervals")) return undefined;
  const { astPlugins, registry } = getDefaultMediaRegistry();
  try {
    const log = parseProbeLogOptions(args);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (
        arg === "-L" ||
        arg === "-buildconf" ||
        arg === "-hwaccels" ||
        arg === "-version" ||
        arg === "--version" ||
        arg === "-h" ||
        arg === "-?" ||
        arg === "-help" ||
        arg === "--help" ||
        arg === "-formats" ||
        arg === "-devices" ||
        arg === "-colors" ||
        arg === "-dispositions" ||
        arg === "-layouts" ||
        arg === "-demuxers" ||
        arg === "-muxers" ||
        arg === "-codecs" ||
        arg === "-decoders" ||
        arg === "-encoders" ||
        arg === "-protocols" ||
        arg === "-filters" ||
        arg === "-bsfs"
      ) {
        return formatIntrospectionOutput(arg, astPlugins, "ffprobe", args[i + 1]);
      }
    }

    const parsed = parseProbeArguments(args);
    if (log.explicit && log.level >= 32) return undefined;
    if (parsed.missingInput) return undefined;
    if (parsed.listSinks) return "";
    if (parsed.outputTarget !== undefined || !parsed.ignoreLoop || parsed.loop || parsed.maxAlloc !== undefined) return undefined;
    if (parsed.showSections) return Array.from(formatProbeSections()).join("");
    const { findStreamInfo, printFormat, showPackets, showData, showDataHash, showFrames,
      countFrames, countPackets, useTfdt, exportXmp, ignoreLength, maxSize, explicitFormat, inputTarget, videoSize, pixelFormat, frameRate, patternType, tsFromFile, exportPathMetadata } = parsed;
    if (explicitFormat === "lavfi" || new StringValidation(printFormat).requested) return undefined;
    if (!inputTarget) return Array.from(formatFfprobeResultChunks({ streams: [], chapters: [] }, parsed)).join("");
    const imagePlugin = explicitFormat ? registry.findByFormatName(explicitFormat) : registry.findByFilename(inputTarget);
    if (inputTarget.startsWith("concat:") || tsFromFile !== 0 || imagePlugin?.id === "image2" && (parsed.patternType === "glob" || patternType !== "none" && imageSequenceFilename(inputTarget, 0) !== undefined)) return undefined;
    if (inputTarget.startsWith("data:") || isNetworkInput(inputTarget)) return undefined;
    let bytes: Uint8Array | undefined;
    if (isStdin(inputTarget)) {
      bytes = inBytes;
    } else {
      bytes = readFileSync?.(inputTarget);
    }
    if (!bytes || bytes.byteLength > 262144) return undefined;
    const budget = new MediaBudgetTracker();
    budget.checkInputBytes(bytes.byteLength);
    const plugin = registry.detect(bytes, inputTarget, explicitFormat === "image2pipe" ? "image2" : explicitFormat);
    if (explicitFormat !== "rawvideo" && (!plugin || !plugin.canDemux)) return undefined;
    if ((plugin?.id === "mp4" || plugin?.id === "mov") && (
      args.includes("-advanced_editlist") || args.includes("-ignore_editlist") ||
      parseMp4Boxes(bytes, 0, 0, budget).find(box => box.type === "moov")?.children?.some(trak => trak.type === "trak" &&
        trak.children?.find(box => box.type === "edts")?.children?.some(box => box.type === "elst" && box.payload.length >= 8 &&
          new DataView(box.payload.buffer, box.payload.byteOffset, box.payload.byteLength).getUint32(4) > 1)))) return undefined;
    const raw = explicitFormat === "rawvideo" ? probeRawVideo(bytes, inputTarget, videoSize, pixelFormat, frameRate, budget) : undefined;
    const probeOptions = {
      useTfdt, exportXmp, ignoreLength, maxSize, seekable: !isStdin(inputTarget),
      filename: inputTarget,
      budget,
      showPackets: showPackets || countPackets,
      showFrames: showFrames || countFrames,
    };
    const imagePipe = plugin?.id === "image2" && explicitFormat !== "image2";
    let probeResult = raw ? { ...raw, packets: Array.from(raw.packets ?? []), frames: Array.from(raw.frames ?? []) }
      : imagePipe ? probeImagePipe(bytes, plugin!, probeOptions, budget, frameRate) : plugin!.probe(bytes, probeOptions);
    if (!imagePipe && plugin?.id === "image2" && frameRate !== undefined) probeResult = applyImageFrameRate(probeResult, frameRate);
    const codec = probeResult.streams[0]?.codec_name;
    if ((!explicitFormat || explicitFormat === "bmp_pipe") && plugin?.id === "image2" && isImagePipe(codec, bytes)) {
      const name = codec === "mjpeg" ? "jpeg" : codec;
      probeResult = { ...probeResult, frames: probeResult.frames?.map(frame => ({ ...frame, pkt_pos: frame.pkt_pos ?? "0" })),
        format: { ...probeResult.format, format_name: `${name}_pipe`, format_long_name: `piped ${name} sequence` } };
    }
    if ((showData || showDataHash) && !raw && !probeResult.packetData && !["wav", "w64", "mp3", "flac", "mp4", "mov", "caf", "voc", "ircam", "nistsphere", "amr"].includes(plugin!.id)) return undefined;
    const packets = showData || showDataHash ? probeResult.packets?.map(packet => {
      if (probeResult.packetData?.has(`${packet.stream_index}:${packet.dataOffset ?? packet.pos}:${packet.size}`)
        || probeResult.packetData?.has(`${packet.pos}:${packet.size}`)) return packet;
      const offset = Number(packet.pos), size = Number(packet.size);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size < 0 || offset + size > bytes.length)
        throw new Error("Invalid packet data span");
      return { ...packet, ...(showData ? { data: "\n" + [...packetHexRows(bytes.subarray(offset, offset + size))].join("") } : {}), ...(showDataHash ? { data_hash: packetHash(bytes.subarray(offset, offset + size), showDataHash) } : {}) };
    }) : probeResult.packets;
    const probeOut = formatFfprobeResult({ ...probeResult, packets: exportPathMetadata && plugin?.id === "image2" && !isStdin(inputTarget)
      ? packets?.map(packet => ({ ...packet, ...imagePathMetadata(inputTarget) })) : packets }, parsed, findStreamInfo && (!explicitFormat || explicitFormat === "mp3") ? { bytes, args } : undefined);
    return probeOut.includes("\0") ? undefined : probeOut;
  } catch {
    return undefined;
  }
}
