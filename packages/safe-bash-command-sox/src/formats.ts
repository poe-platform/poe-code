import { AudioMemory } from "./memory.js";
import {
  allMediaAsts,
  MediaBudgetTracker,
  decodeMp3Track,
  decodeVorbisFrames,
  type MediaDocument,
  type MediaAudioData
} from "@poe-code/mp4-ast";
import { parseAudio, readOgg, type PcmAudio } from "@poe-code/audio-ast";
import type { FormatOptions } from "./process.js";

const formats = allMediaAsts();

export function reversePcm8(bytes: Uint8Array, options: FormatOptions, charge: (samples: number) => void): void {
  charge(bytes.length);
  for (let offset = 0; offset < bytes.length; offset++) {
    if (offset % 4096 === 0) charge(0);
    let byte = bytes[offset]!;
    if (options.reverseNibbles) byte = ((byte & 0x0f) << 4) | (byte >>> 4);
    if (options.reverseBits) {
      byte = ((byte & 0x55) << 1) | ((byte >>> 1) & 0x55);
      byte = ((byte & 0x33) << 2) | ((byte >>> 2) & 0x33);
      byte = ((byte & 0x0f) << 4) | (byte >>> 4);
    }
    bytes[offset] = byte;
  }
}

function formatId(options: FormatOptions): string | undefined {
  if (options.type !== "raw")
    return (
      ({ aif: "aiff", aifc: "aiff", snd: "au", vorbis: "ogg" } as Record<string, string>)[
        options.type ?? ""
      ] ?? options.type
    );
  const encoding = options.encoding ?? "signed-integer";
  if (encoding === "mu-law") return "mulaw";
  if (encoding === "a-law") return "alaw";
  const prefix = (
    { "signed-integer": "s", "unsigned-integer": "u", "floating-point": "f" } as Record<
      string,
      string
    >
  )[encoding];
  if (!prefix) throw new Error("Unsupported raw encoding");
  const bits = options.bits ?? 16;
  return prefix + bits + (bits === 8 ? "" : (options.endian ?? "le"));
}

function readFormatHeader(
  data: Uint8Array,
  options: FormatOptions,
  maxSamples: number,
  memory: AudioMemory
) {
  if (options.type === "raw" && options.rate === undefined)
    throw new Error("Raw input requires a sample rate (-r)");
  const id = formatId(options);
  const format = id
    ? formats.find((format) => format.id === id)
    : formats.find(
        (format) =>
          ["wav", "aiff", "au", "flac", "mp3", "ogg"].includes(format.id) && format.detect(data)
      );
  if (!format) throw new Error("Unsupported audio format");
  const budget = new MediaBudgetTracker({
    maxMemoryBytes: maxSamples * 16 + 64 * 65536 * 8 + data.length * 4,
    maxSamplesPerTrack: maxSamples,
    maxStreams: 1,
    maxBoxDepth: 64
  });
  const parseOptions = { budget, sampleRate: options.rate, channels: options.channels, ignoreLength: options.ignoreLength };
  // Container records and decoded metadata can have one entry per input byte.
  // Keep their bounded string/record storage with the input metadata.
  const releaseMetadata = memory.reserve(data.length * 32);
  const doc = format.parse(data, { ...parseOptions, decodeAudio: false });
  const track = doc.tracks.find((track) => track.type === "audio");
  const description = track?.codecDescriptions[0];
  if (!track || !description) throw new Error("No audio stream");
  const channels = description.channels!,
    sampleRate = description.sampleRate!;
  const bound = (frames: number) => {
    if (
      !Number.isSafeInteger(frames) ||
      frames < 0 ||
      !Number.isSafeInteger(channels) ||
      channels < 1 ||
      channels > 64 ||
      frames * channels > maxSamples
    )
      throw new Error("Audio sample limit exceeded");
  };
  // AIFF COMM may contain SoX's nonseekable length placeholder. The parser
  // decodes complete SSND frames, so budget that payload rather than COMM.
  const frames = format.id === "aiff" && description.codecName.startsWith("pcm_")
    ? track.samples.reduce((frames, sample) => frames + sample.duration, 0)
    : Math.round((track.duration * sampleRate) / track.timescale);
  bound(frames);
  const codec = description.codecName;
  const encoding = codec.startsWith("pcm_f")
    ? "floating-point"
    : codec.startsWith("pcm_u") && codec !== "pcm_mulaw"
      ? "unsigned-integer"
      : codec === "pcm_mulaw"
        ? "mu-law"
        : codec === "pcm_alaw"
          ? "a-law"
          : codec.startsWith("pcm_s")
            ? "signed-integer"
            : undefined;
  if (options.type !== "raw" && options.encoding && options.encoding !== encoding)
    throw new Error("Input encoding override disagrees with audio header");
  if (options.channels !== undefined && options.channels !== channels)
    throw new Error("Input channel override disagrees with audio header");
  if (options.bits !== undefined && options.bits !== description.bitsPerSample)
    throw new Error("Input precision override disagrees with audio header");
  return { format, budget, parseOptions, doc, track, description, channels, sampleRate, frames, bound, encoding, codec, releaseMetadata };
}

export function copyPcm16Wav(
  data: Uint8Array,
  options: FormatOptions,
  maxSamples: number,
  maxOutputBytes: number,
  charge: (samples: number) => void,
  memory: AudioMemory
): Uint8Array | undefined {
  if (options.type !== undefined && options.type !== "wav") return;
  if (!formats.find(format => format.id === "wav")!.detect(data)) return;
  const input = readFormatHeader(data, options, maxSamples, memory);
  if (input.codec !== "pcm_s16le" || input.description.bitsPerSample !== 16) {
    input.releaseMetadata();
    return;
  }
  charge(input.frames * input.channels);
  // Packet durations exclude incomplete frames and respect declared WAV lengths.
  // Copy only the parser's admitted PCM, never RIFF chunks, padding or trailing bytes.
  let frames = 0;
  for (const packet of input.track.samples) {
    charge(0);
    frames += packet.duration;
  }
  input.bound(frames);
  const size = frames * input.channels * 2;
  if (size > maxOutputBytes) throw new Error("Output byte limit exceeded");
  charge(frames * input.channels);
  const bytes = memory.allocate(size, () => new Uint8Array(size));
  let offset = 0;
  for (const packet of input.track.samples) {
    charge(0);
    const length = packet.duration * input.channels * 2;
    bytes.set(packet.data.subarray(0, length), offset);
    offset += length;
  }
  return bytes;
}

export function readFormat(
  data: Uint8Array,
  options: FormatOptions,
  maxSamples: number,
  charge: (samples: number) => void,
  memory = new AudioMemory()
) {
  const { format, budget, parseOptions, doc, track, description, channels, sampleRate, frames, bound, encoding, codec } =
    readFormatHeader(data, options, maxSamples, memory);
  charge(frames * channels);
  // Decode scratch includes the native sample representation and its copied
  // Float64 channels. Compressed codecs additionally retain block/filter state.
  const compressed = ["flac", "mp3", "vorbis"].includes(description.codecName);
  const releaseDecode = memory.reserve(compressed
    ? budget.limits.maxMemoryBytes!
    : frames * channels * 32);
  let audio: MediaAudioData | undefined;
  if (description.codecName === "mp3") audio = decodeMp3Track(track);
  else if (description.codecName === "vorbis") {
    const chunks = [];
    let count = 0;
    for (const frame of decodeVorbisFrames(track)) {
      // Vorbis overlap windows can extend past the final Ogg granule.
      const length = Math.min(frame.channelData[0]!.length, frames - count);
      chunks.push(frame.channelData.map(channel => channel.subarray(0, length)));
      count += length;
      if (count === frames) break;
    }
    const channelData = Array.from({ length: channels }, () => new Float64Array(count));
    let offset = 0;
    for (const chunk of chunks) {
      for (let channel = 0; channel < channels; channel++)
        channelData[channel]!.set(chunk[channel]!, offset);
      offset += chunk[0]!.length;
    }
    audio = { sampleRate, channels, channelData };
  } else
    audio = format
      .parse(data, parseOptions)
      .tracks.find((track) => track.type === "audio")?.decodedAudio;
  if (!audio) throw new Error("Unsupported audio encoding");
  bound(audio.channelData[0]!.length);
  // Retain encoded records: normalized tags merge repeats and split embedded LF.
  let comments: Uint8Array | undefined;
  if (format.id === "flac") {
    charge(data.length);
    comments = parseAudio(data).nodes.find(node => node.type === "VORBIS_COMMENT" &&
      (node.fields?.comments as string[]).length > 0)?.data;
  } else if (format.id === "ogg" && codec === "vorbis") {
    charge(data.length);
    const { packets } = readOgg(data);
    const packet = packets.find((packet, index) => index > 0 && packet.serial === packets[0]!.serial)!;
    // The container parser already validated the Vorbis prefix and framing byte.
    comments = packet.data.subarray(7, packet.data.length - 1);
  }
  const result = {
    comments,
    format: format.id,
    pcm: {
      sampleRate: options.rate ?? sampleRate,
      channels: audio.channelData.map((channel) => memory.allocate(channel.length * 8, () => Float64Array.from(channel)))
    },
    tags: Object.fromEntries(
      Object.entries({ ...doc.metadata, ...doc.metadata.custom }).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string"
      )
    ),
    bits: codec === "flac" || (encoding && !["mu-law", "a-law"].includes(encoding))
      ? description.bitsPerSample
      : 16,
    floating: encoding === "floating-point"
  };
  releaseDecode();
  return result;
}

export function writeFormat(
  pcm: PcmAudio,
  options: FormatOptions,
  tags: MediaDocument["metadata"],
  bits: number,
  floating: boolean,
  memory: AudioMemory,
  maxOutputBytes: number,
  charge: (samples: number) => void,
  comments?: Uint8Array,
  repeatable = false
): Uint8Array {
  const type = options.type ?? "wav";
  if (type !== "flac") comments = undefined;
  if (comments && comments.length > 0xffffff) throw new Error("FLAC metadata block too large");
  const id = formatId({
    ...options,
    type,
    bits,
    encoding: options.encoding ?? (floating ? "floating-point" : "signed-integer")
  });
  const format = formats.find((format) => format.id === id);
  if (!format) throw new Error("Unsupported audio output format");
  const codec =
    (
      {
        "mu-law": "pcm_mulaw",
        "a-law": "pcm_alaw",
        "ima-adpcm": "adpcm_ima_wav",
        "ms-adpcm": "adpcm_ms"
      } as Record<string, string>
    )[options.encoding ?? ""] ??
    (type === "ogg" || type === "vorbis"
      ? "vorbis"
      : type === "flac" || type === "mp3"
        ? type
        : type === "raw"
          ? "pcm_" + id
          : "pcm_" +
            (floating ? "f" : bits === 8 && type === "wav" ? "u" : "s") +
            bits +
            (bits === 8 ? "" : type === "wav" ? "le" : "be"));
  const duration = pcm.channels[0]!.length;
  const samples = duration * pcm.channels.length;
  const companded = codec === "pcm_mulaw" || codec === "pcm_alaw";
  if (companded) {
    if (samples > maxOutputBytes) throw new Error("Output byte limit exceeded");
    charge(samples);
  }
  const narrow = (type === "raw" || id === "aiff") &&
    ["pcm_s8", "pcm_s16le", "pcm_s16be", "pcm_s24le", "pcm_s24be"].includes(codec);
  const defaultAiffComment = id === "aiff" && type !== "aifc" && codec.startsWith("pcm_s") &&
    tags.comment === undefined && options.comment === undefined;
  let pcmBytes = 0;
  if (narrow || defaultAiffComment || (type === "aifc" && codec.startsWith("pcm_s")) ||
      (type === "raw" && (floating || options.encoding === "unsigned-integer"))) {
    pcmBytes = samples * bits / 8;
    if (id === "aiff") {
      pcmBytes += (type === "aifc" ? 72 : 54) + pcmBytes % 2;
      if (defaultAiffComment) pcmBytes += 34; // COMT header, one record and 16-byte text.
      for (const value of [tags.title, tags.custom?.author, tags.copyright, tags.comment]) {
        if (!value) continue;
        charge(value.length);
        let bytes = 0;
        for (const character of value) {
          const point = character.codePointAt(0)!;
          bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
        }
        pcmBytes += 8 + bytes + bytes % 2;
      }
    }
    // Include AIFF chunks and padding before the serializer allocates any buffers.
    if (!Number.isSafeInteger(pcmBytes) || pcmBytes > maxOutputBytes)
      throw new Error("Output byte limit exceeded");
    charge(samples);
    if (defaultAiffComment) charge(pcmBytes);
  }
  const encoded = companded ? memory.allocate(samples, () => new Uint8Array(samples)) : undefined;
  if (encoded) {
    const alaw = codec === "pcm_alaw";
    const scale = alaw ? 4096 : 8192;
    for (let frame = 0; frame < duration; frame++) {
      if (frame % 4096 === 0) charge(0);
      for (let channel = 0; channel < pcm.channels.length; channel++) {
        // SoX raw.c narrows to 13/14 bits with a positive half-step before
        // G.711 companding. FFmpeg's PCM16 midpoint tables differ here.
        const sample = Math.max(-scale, Math.min(scale - 1, Math.round(pcm.channels[channel]![frame]! * scale)));
        const mask = alaw ? (sample < 0 ? 0x55 : 0xd5) : (sample < 0 ? 0x7f : 0xff);
        const magnitude = alaw ? (sample < 0 ? -sample - 1 : sample) : Math.min(8159, Math.abs(sample)) + 33;
        // Segment ends are 31, 63, ... for A-law and 63, 127, ... for mu-law.
        const segment = Math.max(0, (alaw ? 27 : 26) - Math.clz32(magnitude));
        const code = segment >= 8 ? 0x7f
          : (segment << 4) | ((magnitude >> (alaw ? Math.max(1, segment) : segment + 1)) & 15);
        encoded[frame * pcm.channels.length + channel] = code ^ mask;
      }
    }
  }
  const doc: MediaDocument = {
    containerFormat: type,
    timescale: pcm.sampleRate,
    duration,
    durationSeconds: duration / pcm.sampleRate,
    metadata: comments ? {} : tags,
    tracks: [
      {
        id: 1,
        type: "audio",
        handlerType: "soun",
        timescale: pcm.sampleRate,
        duration,
        language: "und",
        enabled: true,
        codecDescriptions: [
          {
            formatFourCC: codec,
            codecName: codec,
            sampleRate: pcm.sampleRate,
            channels: pcm.channels.length,
            bitsPerSample: companded ? 8 : bits
          }
        ],
        samples: encoded ? [{ data: encoded, size: encoded.length, dts: 0, pts: 0, cts: 0,
          duration, isKeyframe: true, sampleDescriptionIndex: 1 }] : [],
        decodedAudio: {
          sampleRate: pcm.sampleRate,
          channels: pcm.channels.length,
          channelData: pcm.channels
        }
      }
    ]
  };
  // The external serializers retain packet arrays and codec scratch. Admit
  // their existing codec ceiling plus linear PCM/packet storage before entry.
  const compressed = ["flac", "mp3", "ogg", "vorbis"].includes(type);
  const maximum = Math.max(65536 + samples * 16, pcmBytes);
  const releaseEncoding = memory.reserve(maximum * 4 + (compressed ? 64 * 65536 * 8 : 0));
  let bytes = memory.allocate(maximum, () => {
    if (narrow) {
      // Effects are finished. Narrow their owned channels in place so the shared
      // FFmpeg serializer sees exact integers without another full signal copy.
      const scale = 2 ** (bits - 1);
      for (const channel of pcm.channels) {
        for (let frame = 0; frame < channel.length; frame++) {
          if (frame % 4096 === 0) charge(0);
          channel[frame] = Math.max(-scale, Math.min(scale - 1, Math.round(channel[frame]! * scale))) / scale;
        }
      }
    }
    const result = format.serialize(doc, {
      audioCodec: companded ? "copy" : codec, sampleFormat: bits > 16 ? "s32" : "s16",
      limits: { maxOutputBytes }
    });
    if (encoded) memory.free([encoded]);
    return result;
  });
  if (defaultAiffComment) {
    // SoX owns this default; the shared AIFF writer also serves FFmpeg.
    const result = memory.allocate(pcmBytes, () => new Uint8Array(pcmBytes));
    result.set(bytes.subarray(0, 12));
    result.set(bytes.subarray(12), 46);
    const view = new DataView(result.buffer);
    view.setUint32(4, result.length - 8);
    view.setUint32(12, 0x434f4d54); // COMT
    view.setUint32(16, 26);
    view.setUint16(20, 1);
    view.setUint32(22, (repeatable ? 0 : Math.floor(Date.now() / 1000)) + 2082844800); // Seconds since 1904.
    view.setUint16(28, 16); // Marker ID at 26 remains zero.
    new TextEncoder().encodeInto("Processed by SoX", result.subarray(30, 46));
    memory.free([bytes]);
    bytes = result;
  }
  if (id === "au" && Object.keys(tags).length === 0) {
    // SoX supplies a default annotation for untagged audio. Keep this policy
    // outside the shared FFmpeg serializer and admit the enlarged file first.
    const offset = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
    const size = 44 + bytes.length - offset;
    if (size > maxOutputBytes) throw new Error("Output byte limit exceeded");
    charge(size);
    const annotated = memory.allocate(size, () => new Uint8Array(size));
    annotated.set(bytes.subarray(0, 24));
    new DataView(annotated.buffer).setUint32(4, 44);
    new TextEncoder().encodeInto("Processed by SoX", annotated.subarray(24, 44));
    annotated.set(bytes.subarray(offset), 44);
    memory.free([bytes]);
    bytes = annotated;
  }
  // SoX's wider integer and floating-point writers accept reversal as a no-op.
  // Read the serialized payload boundary so annotations and padding stay intact.
  if ((codec === "pcm_s8" || codec === "pcm_u8") && (options.reverseBits || options.reverseNibbles)) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;
    if (id === "au") offset = view.getUint32(4);
    else if (id === "aiff") {
      offset = 12;
      while (view.getUint32(offset) !== 0x53534e44) { // SSND
        charge(1);
        const size = view.getUint32(offset + 4);
        offset += 8 + size + size % 2;
      }
      offset += 16 + view.getUint32(offset + 8);
    }
    reversePcm8(bytes.subarray(offset, offset + samples), options, charge);
  }
  if (comments) {
    // With no normalized tags the encoder emits only STREAMINFO and audio frames.
    // Insert the original length-prefixed block without decoding/re-encoding it.
    const size = bytes.length + 4 + comments.length;
    if (size > maxOutputBytes) throw new Error("Output byte limit exceeded");
    charge(size);
    const result = memory.allocate(size, () => new Uint8Array(size));
    const end = 42;
    result.set(bytes.subarray(0, end));
    result[4] = 0; // STREAMINFO is no longer the last metadata block.
    result.set([0x84, comments.length >>> 16, (comments.length >>> 8) & 255, comments.length & 255], end);
    result.set(comments, end + 4);
    result.set(bytes.subarray(end), end + 4 + comments.length);
    memory.free([bytes]);
    releaseEncoding();
    return result;
  }
  releaseEncoding();
  return bytes;
}
