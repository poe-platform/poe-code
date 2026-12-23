import type { ImageMetadata } from "@poe-code/image-ast/portable";
import { BinaryReader } from './binary.js';
import { COLOR_PRIMARIES, COLOR_TRANSFERS, H264_COLOR_SPACES, parseH264Sps } from './codecs.js';
import type { MediaCodecDescription, MediaTrackType } from './types.js';
import type { Mp4AudioSpecificMetadata } from './esds-source.js';

export type Mp4CodecMetadata = Omit<MediaCodecDescription, 'avcC' | 'hvcC' | 'av1C' | 'vpcC' | 'esds' | 'dOps' | 'rawStsdEntryBytes'>;
type MutableMetadata = { -readonly [K in keyof Mp4CodecMetadata]: Mp4CodecMetadata[K] };
export type CodecEntryState = { metadata: MutableMetadata; kind?: 'video' | 'audio'; childOffset?: number; colr?: Uint8Array };
export type CodecMetadataChild =
  | { type: 'avcC'; extradataSize: number; profileIdc: number; profileCompatibility: number; levelIdc: number; nalLengthSize: number; sps?: Uint8Array | undefined }
  | { type: 'hvcC'; generalLevelIdc: number; generalProfileIdc: number; bitDepthLumaMinus8: number }
  | { type: 'av1C'; seqProfile: number; seqLevelIdx0: number; highBitdepth: boolean }
  | { type: 'vpcC'; profile: number; level: number }
  | { type: 'esds' | 'wave-esds'; config: Mp4AudioSpecificMetadata }
  | { type: 'dOps'; inputSampleRate: number; outputChannelCount: number }
  | { type: 'colr' | 'st3d' | 'mdcv' | 'clli'; payload: Uint8Array }
  | { type: 'pasp'; sarWidth: number; sarHeight: number };

/** Scalar interpretation shared by resident entries and caller-owned source ranges. */
export function sampleEntryHeader(formatFourCC: string, body: Uint8Array): CodecEntryState {
  const metadata: MutableMetadata = { formatFourCC, codecName: formatFourCC.trim().toLowerCase(), codecTagString: formatFourCC,
    profile: undefined, level: undefined, width: undefined, height: undefined, pixFmt: undefined,
    sarWidth: undefined, sarHeight: undefined, sampleRate: undefined, channels: undefined, bitsPerSample: undefined };
  const state: CodecEntryState = { metadata }, reader = new BinaryReader(body);
  if (['avc1','avc3','hvc1','hev1','av01','vp08','vp09','mp4v','jpeg','mjpa','png ','s263','raw '].includes(formatFourCC)) {
    state.kind = 'video';
    if (body.length >= 78) {
      reader.skip(24); metadata.width = reader.readU16BE(); metadata.height = reader.readU16BE();
      reader.seek(42);
      const nameLength = Math.min(reader.readU8(), 31);
      metadata.compressorName = reader.readNullTerminatedString(nameLength);
      if (formatFourCC === 'raw ') {
        reader.seek(74);
        metadata.pixFmt = ({ 16: 'rgb555be', 24: 'rgb24', 32: 'argb' } as Record<number, string>)[reader.readU16BE()];
      }
      state.childOffset = 78;
    }
  } else if (['mp4a','Opus','fLaC','alac','ac-3','ec-3','sowt','twos','lpcm','.mp3','ulaw','alaw','ima4','samr','sawb','ms\0E'].includes(formatFourCC)) {
    state.kind = 'audio';
    if (body.length >= 28) {
      reader.skip(8); const version = reader.readU16BE(); reader.skip(6);
      metadata.channels = reader.readU16BE(); metadata.bitsPerSample = reader.readU16BE(); reader.skip(4);
      metadata.sampleRate = Math.round(reader.readU32BE() / 65536);
      state.childOffset = 28 + (version === 1 ? 16 : version === 2 ? 36 : 0);
    }
  } else if (formatFourCC === 'tmcd' && body.length >= 28) {
    // Keep the declared time scale and frame duration for timecode stream probing.
    metadata.extraData = body.slice(8, 28);
    metadata.extradataSize = 20;
  }
  return state;
}

export function applyCodecMetadata(state: CodecEntryState, child: CodecMetadataChild): void {
  const metadata = state.metadata;
  if (state.kind === 'video') {
    if (child.type === 'mdcv') {
      if (child.payload.length < 24) throw new RangeError('Invalid MP4 mastering display metadata');
      const reader = new BinaryReader(child.payload);
      // ISOBMFF stores primaries in green, blue, red order, followed by white and max/min luminance.
      const greenX = reader.readU16BE(), greenY = reader.readU16BE();
      const blueX = reader.readU16BE(), blueY = reader.readU16BE();
      metadata.mp4MasteringDisplay = {
        redX: reader.readU16BE(), redY: reader.readU16BE(), greenX, greenY, blueX, blueY,
        whitePointX: reader.readU16BE(), whitePointY: reader.readU16BE(),
        maxLuminance: reader.readU32BE(), minLuminance: reader.readU32BE()
      };
    } else if (child.type === 'clli') {
      if (child.payload.length < 4) throw new RangeError('Invalid MP4 content light metadata');
      const reader = new BinaryReader(child.payload);
      metadata.mp4ContentLight = { maxContent: reader.readU16BE(), maxAverage: reader.readU16BE() };
    } else if (child.type === 'st3d') {
      if (child.payload.length >= 5 && child.payload[0] === 0 && child.payload[4]! <= 2)
        metadata.mp4StereoMode ??= child.payload[4];
    } else if (child.type === 'colr') {
      if (child.payload.length >= 4) {
        const type = new BinaryReader(child.payload).readFourCC();
        if (type === 'prof') metadata.mp4IccProfile = true;
        else if ((type === 'nclc' && child.payload.length >= 10) || (type === 'nclx' && child.payload.length >= 11))
          state.colr = child.payload.subarray(0, type === 'nclc' ? 10 : 11);
      }
    } else if (child.type === 'avcC') {
      metadata.extradataSize = child.extradataSize;
      metadata.nalLengthSize = child.nalLengthSize;
      metadata.mimeCodecString = `avc1.${[child.profileIdc, child.profileCompatibility, child.levelIdc].map(value => value.toString(16).padStart(2, '0')).join('')}`;
      metadata.codecName = 'h264'; metadata.level = child.levelIdc;
      if (child.sps) {
        const sps = parseH264Sps(child.sps);
        metadata.chromaLocation = sps.chromaLocation;
        metadata.bitDepthLuma = sps.bitDepthLuma;
        metadata.maxNumReorderFrames = sps.maxNumReorderFrames;
        metadata.fieldOrder = sps.fieldOrder;
        if (sps.pictureTiming) metadata.h264PictureTiming = { ...sps.pictureTiming, nalLengthSize: child.nalLengthSize };
        metadata.colorRange = sps.colorRange; metadata.colorSpace = sps.colorSpace;
        metadata.colorPrimaries = sps.colorPrimaries; metadata.colorTransfer = sps.colorTransfer;
        metadata.profile = sps.profileName; metadata.width = sps.width || metadata.width; metadata.height = sps.height || metadata.height;
        metadata.pixFmt = sps.pixFmt; metadata.sarWidth = sps.sarWidth; metadata.sarHeight = sps.sarHeight;
      }
    } else if (child.type === 'hvcC') {
      metadata.codecName = 'hevc'; metadata.level = child.generalLevelIdc;
      metadata.profile = child.generalProfileIdc === 2 ? 'Main 10' : 'Main'; metadata.pixFmt = child.bitDepthLumaMinus8 > 0 ? 'yuv420p10le' : 'yuv420p';
    } else if (child.type === 'av1C') {
      metadata.codecName = 'av1'; metadata.profile = child.seqProfile === 0 ? 'Main' : child.seqProfile === 1 ? 'High' : 'Professional';
      metadata.level = child.seqLevelIdx0; metadata.pixFmt = child.highBitdepth ? 'yuv420p10le' : 'yuv420p';
    } else if (child.type === 'vpcC') {
      metadata.codecName = metadata.formatFourCC === 'vp08' ? 'vp8' : 'vp9'; metadata.profile = `Profile ${child.profile}`; metadata.level = child.level; metadata.pixFmt = 'yuv420p';
    } else if (child.type === 'pasp') {
      // MOV uses av_reduce(..., 32767): keep the closest bounded fraction,
      // including its final partial quotient when the exact ratio is too large.
      const max = 32767;
      let numerator = child.sarWidth || 1, denominator = child.sarHeight || 1;
      let previousWidth = 0, previousHeight = 1, width = 1, height = 0;
      while (denominator) {
        let quotient = Math.floor(numerator / denominator);
        const remainder = numerator % denominator;
        const nextWidth = quotient * width + previousWidth;
        const nextHeight = quotient * height + previousHeight;
        if (nextWidth > max || nextHeight > max) {
          if (width) quotient = Math.floor((max - previousWidth) / width);
          if (height) quotient = Math.min(quotient, Math.floor((max - previousHeight) / height));
          if (denominator * (2 * quotient * height + previousHeight) > numerator * height) {
            width = quotient * width + previousWidth;
            height = quotient * height + previousHeight;
          }
          break;
        }
        previousWidth = width; previousHeight = height;
        width = nextWidth; height = nextHeight;
        numerator = denominator; denominator = remainder;
      }
      metadata.sarWidth = width; metadata.sarHeight = height;
    }
  } else if (state.kind === 'audio') {
    if (child.type === 'esds' || child.type === 'wave-esds') {
      metadata.extradataSize = child.config.decoderSpecificInfoSize;
      if (child.config.extraDataRange) metadata.extraDataRange = child.config.extraDataRange;
      if (child.config.objectTypeIndication === 0x40 && child.config.audioObjectType > 0)
        metadata.mimeCodecString = `mp4a.40.${child.config.audioObjectType}`;
      if (child.config.sampleRate > 0) metadata.sampleRate = child.config.sampleRate;
      if (child.config.samplesPerFrame !== undefined) metadata.samplesPerFrame = child.config.samplesPerFrame;
      if (child.config.channelCount > 0) metadata.channels = child.config.channelCount;
      if (child.config.channelLayout) metadata.channelLayout = child.config.channelLayout;
      if (child.type === 'esds') {
        if (child.config.objectTypeIndication === 0x6b || child.config.objectTypeIndication === 0x69) metadata.codecName = 'mp3';
        else { metadata.codecName = 'aac'; metadata.profile = child.config.audioObjectType === 5 ? 'HE-AAC' : 'LC'; }
      }
    } else if (child.type === 'dOps') {
      metadata.codecName = 'opus'; metadata.sampleRate = child.inputSampleRate || 48000; metadata.channels = child.outputChannelCount || metadata.channels;
    }
  }
}

export function finishCodecMetadata(state: CodecEntryState): Mp4CodecMetadata {
  const metadata = state.metadata, format = metadata.formatFourCC;
  if (state.kind === 'video') {
    const aliases: Record<string,string> = { avc1:'h264',avc3:'h264',hvc1:'hevc',hev1:'hevc',av01:'av1',vp08:'vp8',vp09:'vp9',jpeg:'mjpeg',mjpa:'mjpeg',mp4v:'mpeg4','png ':'png','raw ':'rawvideo' };
    metadata.codecName = aliases[format] ?? metadata.codecName;
    // Container color fills unspecified codec fields, regardless of box order.
    if (state.colr) {
      const reader = new BinaryReader(state.colr);
      const type = reader.readFourCC();
      const primaries = COLOR_PRIMARIES[reader.readU16BE()];
      const transfer = COLOR_TRANSFERS[reader.readU16BE()];
      const space = H264_COLOR_SPACES[reader.readU16BE()];
      metadata.colorPrimaries ??= primaries;
      metadata.colorTransfer ??= transfer;
      metadata.colorSpace ??= space;
      if (type === 'nclx') metadata.colorRange ??= reader.readU8() & 0x80 ? 'pc' : 'tv';
    }
    if (metadata.codecName === 'h264' && metadata.colorRange === 'pc' && metadata.pixFmt)
      metadata.pixFmt = ({ yuv420p: 'yuvj420p', yuv422p: 'yuvj422p', yuv444p: 'yuvj444p' } as Record<string, string>)[metadata.pixFmt] ?? metadata.pixFmt;
  } else if (state.kind === 'audio') {
    if (format === 'mp4a' && metadata.codecName === 'mp4a') { metadata.codecName = 'aac'; metadata.profile ??= 'LC'; }
    else {
      const aliases: Record<string,string> = { Opus:'opus',fLaC:'flac',alac:'alac','ac-3':'ac3','ec-3':'eac3',sowt:'pcm_s16le',twos:'pcm_s16be',lpcm:'pcm_s16le','.mp3':'mp3',ulaw:'pcm_mulaw',alaw:'pcm_alaw',ima4:'adpcm_ima_qt',samr:'amr_nb',sawb:'amr_wb','ms\0E':'adpcm_g726' };
      metadata.codecName = aliases[format] ?? metadata.codecName;
    }
    if (format === 'samr' || format === 'sawb') {
      // AMR is compressed mono audio; sample-entry PCM defaults do not apply.
      metadata.sampleRate = format === 'samr' ? 8000 : 16000;
      metadata.channels = 1;
      metadata.bitsPerSample = 0;
    }
  } else if (format === 'tx3g' || format === 'text') metadata.codecName = 'mov_text';
  else if (format === 'wvtt') metadata.codecName = 'webvtt';
  else if (format === 'stpp') metadata.codecName = 'ttml';
  metadata.mimeCodecString ??= ({ mp3: "mp4a.40.34", flac: "flac", vorbis: "vorbis", opus: "opus", ac3: "ac-3", eac3: "ec-3" } as Record<string, string>)[metadata.codecName];
  return metadata;
}

/** Existing general-media PCM naming, shared by resident and source frame probes. */
export function probeSampleFormat(type: MediaTrackType, codecName: string): string | undefined {
  if (type !== 'audio') return undefined;
  return ({ pcm_u8: 'u8', pcm_s8: 'u8', pcm_mulaw: 's16', pcm_alaw: 's16', pcm_vidc: 's16',
    pcm_s16le: 's16', pcm_s16be: 's16', pcm_s24le: 's32', pcm_s24be: 's32',
    pcm_s64le: 's64', pcm_s64be: 's64',
    pcm_u16le: 's16', pcm_u16be: 's16', pcm_u24le: 's32', pcm_u24be: 's32', pcm_u32le: 's32', pcm_u32be: 's32', pcm_s32le: 's32', pcm_s32be: 's32', pcm_f32le: 'flt', pcm_f32be: 'flt', pcm_f64le: 'dbl', pcm_f64be: 'dbl' } as Record<string, string>)[codecName] ?? 'fltp';
}

/** Mono/stereo counts have conventional layouts; other counts need codec metadata. */
export function probeChannelLayout(codec: Mp4CodecMetadata | undefined): string | undefined {
  return codec?.channelLayout ?? ({ 1: 'mono', 2: 'stereo' } as Record<number, string>)[codec?.channels ?? 0];
}

/** Cover artwork has an image header rather than a video sample entry. */
export function probePictureFormat(image: ImageMetadata): string | undefined {
  if (image.format === 'png') {
    if (image.isPalette) return 'pal8';
    if (image.channels === 1) return image.bitsPerSample === 1 ? 'monob' : image.depth === 'ushort' ? 'gray16be' : 'gray';
    if (image.channels === 2) return image.depth === 'ushort' ? 'ya16be' : 'ya8';
    if (image.channels === 3) return image.depth === 'ushort' ? 'rgb48be' : 'rgb24';
    if (image.channels === 4) return image.depth === 'ushort' ? 'rgba64be' : 'rgba';
  } else if (image.format === 'jpeg') {
    if (image.channels === 1) return 'gray';
    return ({ '2x2,1x1,1x1': 'yuvj420p', '2x1,1x1,1x1': 'yuvj422p',
      '1x1,1x1,1x1': 'yuvj444p', '1x2,1x1,1x1': 'yuvj440p',
      '4x1,1x1,1x1': 'yuvj411p' } as Record<string, string>)[image.jpegSamplingFactor ?? ''];
  }
  return undefined;
}
