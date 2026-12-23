import type { Mp4SampleSteps, Mp4TableRange } from './mp4-sample-source.js';
import { decodeH264 } from "@poe-code/media-codecs";
import {
  BinaryReader,
  BinaryWriter,
  BitReader,
  BitWriter,
  escapeRbsp,
  makeBox,
  detachBytesBuffer,
  rgbaToYuv420p,
  unescapeRbsp,
  yuv420pToRgba
} from "./binary.js";
import type {
  MediaBudgetTracker,
  Mp4AudioSpecificConfig,
  Mp4Av1CConfig,
  Mp4AvcCConfig,
  Mp4HvcCConfig,
  Mp4OpusConfig,
  Mp4VpcCConfig
} from "./types.js";

export interface ParsedH264Sps {
  readonly profileIdc: number;
  readonly profileName: string;
  readonly constraintFlags: number;
  readonly levelIdc: number;
  readonly spsId: number;
  readonly chromaFormatIdc: number;
  readonly pixFmt: string;
  readonly bitDepthLuma: number;
  readonly bitDepthChroma: number;
  readonly width: number;
  readonly height: number;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly sarWidth: number | undefined;
  readonly sarHeight: number | undefined;
  readonly fps?: number | undefined;
  readonly maxNumRefFrames: number;
  readonly maxNumReorderFrames?: number | undefined;
  readonly colorRange?: string | undefined;
  readonly colorSpace?: string | undefined;
  readonly colorPrimaries?: string | undefined;
  readonly colorTransfer?: string | undefined;
  readonly chromaLocation?: string | undefined;
  readonly fieldOrder: "progressive" | "unknown";
  readonly pictureTiming?: { readonly delayBits: number } | undefined;
}

const H264_PROFILES: Record<number, string> = {
  66: "Baseline",
  77: "Main",
  88: "Extended",
  100: "High",
  110: "High 10",
  122: "High 4:2:2",
  244: "High 4:4:4 Predictive"
};

export const COLOR_PRIMARIES: Record<number, string> = {
  1: 'bt709', 4: 'bt470m', 5: 'bt470bg', 6: 'smpte170m',
  7: 'smpte240m', 8: 'film', 9: 'bt2020', 10: 'smpte428', 11: 'smpte431',
  12: 'smpte432', 22: 'ebu3213'
};

export const COLOR_TRANSFERS: Record<number, string> = {
  1: 'bt709', 4: 'bt470m', 5: 'bt470bg', 6: 'smpte170m',
  7: 'smpte240m', 8: 'linear', 9: 'log100', 10: 'log316', 11: 'iec61966-2-4',
  12: 'bt1361e', 13: 'iec61966-2-1', 14: 'bt2020-10', 15: 'bt2020-12',
  16: 'smpte2084', 17: 'smpte428', 18: 'arib-std-b67'
};

export const H264_COLOR_SPACES: Record<number, string> = {
  0: 'gbr', 1: 'bt709', 4: 'fcc', 5: 'bt470bg', 6: 'smpte170m',
  7: 'smpte240m', 8: 'ycgco', 9: 'bt2020nc', 10: 'bt2020c',
  11: 'smpte2085', 12: 'chroma-derived-nc', 13: 'chroma-derived-c', 14: 'ictcp'
};

const H264_SAR_TABLE: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, 1],
  [12, 11],
  [10, 11],
  [16, 11],
  [40, 33],
  [24, 11],
  [20, 11],
  [32, 11],
  [80, 33],
  [18, 11],
  [15, 11],
  [64, 33],
  [160, 99],
  [4, 3],
  [3, 2],
  [2, 1]
];

const AAC_SAMPLE_RATES: readonly number[] = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350
];

function skipScalingList(bits: BitReader, sizeOfScalingList: number): void {
  let lastScale = 8;
  let nextScale = 8;
  for (let j = 0; j < sizeOfScalingList; j++) {
    if (nextScale !== 0) {
      const deltaScale = bits.readSE();
      nextScale = (lastScale + deltaScale + 256) % 256;
    }
    lastScale = nextScale === 0 ? lastScale : nextScale;
  }
}

export function parseH264Sps(nalu: Uint8Array): ParsedH264Sps {
  const rbsp = unescapeRbsp(nalu);
  const startByte = (rbsp[0]! & 0x1f) === 7 ? 1 : 0;
  const bits = new BitReader(rbsp, startByte * 8);

  const profileIdc = bits.readBits(8);
  const constraintFlags = bits.readBits(8);
  const levelIdc = bits.readBits(8);
  const spsId = bits.readUE();

  let chromaFormatIdc = 1;
  let bitDepthLuma = 8;
  let bitDepthChroma = 8;
  let separateColourPlaneFlag = 0;

  if (
    profileIdc === 100 ||
    profileIdc === 110 ||
    profileIdc === 122 ||
    profileIdc === 244 ||
    profileIdc === 44 ||
    profileIdc === 83 ||
    profileIdc === 86 ||
    profileIdc === 118 ||
    profileIdc === 128 ||
    profileIdc === 138 ||
    profileIdc === 139 ||
    profileIdc === 134 ||
    profileIdc === 135
  ) {
    chromaFormatIdc = bits.readUE();
    if (chromaFormatIdc === 3) {
      separateColourPlaneFlag = bits.readBit();
    }
    bitDepthLuma = bits.readUE() + 8;
    bitDepthChroma = bits.readUE() + 8;
    bits.readBit(); // qpprime_y_zero_transform_bypass_flag
    const seqScalingMatrixPresent = bits.readBit();
    if (seqScalingMatrixPresent) {
      const count = chromaFormatIdc !== 3 ? 8 : 12;
      for (let i = 0; i < count; i++) {
        const present = bits.readBit();
        if (present) {
          skipScalingList(bits, i < 6 ? 16 : 64);
        }
      }
    }
  }

  bits.readUE(); // log2_max_frame_num_minus4
  const picOrderCntType = bits.readUE();
  if (picOrderCntType === 0) {
    bits.readUE(); // log2_max_pic_order_cnt_lsb_minus4
  } else if (picOrderCntType === 1) {
    bits.readBit(); // delta_pic_order_always_zero_flag
    bits.readSE(); // offset_for_non_ref_pic
    bits.readSE(); // offset_for_top_to_bottom_field
    const numRefFramesInPicOrderCntCycle = bits.readUE();
    for (let i = 0; i < numRefFramesInPicOrderCntCycle; i++) {
      bits.readSE();
    }
  }

  const maxNumRefFrames = bits.readUE();
  bits.readBit(); // gaps_in_frame_num_value_allowed_flag
  const picWidthInMbsMinus1 = bits.readUE();
  const picHeightInMapUnitsMinus1 = bits.readUE();
  const frameMbsOnlyFlag = bits.readBit();
  if (!frameMbsOnlyFlag) {
    bits.readBit(); // mb_adaptive_frame_field_flag
  }
  bits.readBit(); // direct_8x8_inference_flag

  let cropLeft = 0;
  let cropRight = 0;
  let cropTop = 0;
  let cropBottom = 0;
  const frameCroppingFlag = bits.readBit();
  if (frameCroppingFlag) {
    cropLeft = bits.readUE();
    cropRight = bits.readUE();
    cropTop = bits.readUE();
    cropBottom = bits.readUE();
  }

  const codedWidth = (picWidthInMbsMinus1 + 1) * 16;
  const codedHeight = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16;

  const chromaArrayType = separateColourPlaneFlag === 0 ? chromaFormatIdc : 0;
  const cropUnitX = chromaArrayType === 0 ? 1 : chromaArrayType === 3 ? 1 : 2;
  const cropUnitY =
    (chromaArrayType === 1 ? 2 : 1) * (2 - frameMbsOnlyFlag);

  const width = Math.max(1, codedWidth - (cropLeft + cropRight) * cropUnitX);
  const height = Math.max(1, codedHeight - (cropTop + cropBottom) * cropUnitY);

  let sarWidth: number | undefined;
  let sarHeight: number | undefined;
  let fps: number | undefined;
  let maxNumReorderFrames: number | undefined;
  let colorRange: string | undefined;
  let colorSpace: string | undefined;
  let colorPrimaries: string | undefined;
  let colorTransfer: string | undefined;
  let chromaLocation: string | undefined = "left";
  let pictureTiming: ParsedH264Sps["pictureTiming"];

  const vuiPresent = bits.readBit();
  if (vuiPresent && bits.bitsRemaining > 0) {
    const aspectRatioInfoPresent = bits.readBit();
    if (aspectRatioInfoPresent) {
      const aspectRatioIdc = bits.readBits(8);
      if (aspectRatioIdc === 255) {
        sarWidth = bits.readBits(16) || 1;
        sarHeight = bits.readBits(16) || 1;
      } else if (aspectRatioIdc < H264_SAR_TABLE.length) {
        sarWidth = H264_SAR_TABLE[aspectRatioIdc]![0];
        sarHeight = H264_SAR_TABLE[aspectRatioIdc]![1];
      }
    }
    const overscanInfoPresent = bits.readBit();
    if (overscanInfoPresent) bits.readBit();
    const videoSignalTypePresent = bits.readBit();
    if (videoSignalTypePresent) {
      bits.readBits(3);
      colorRange = bits.readBit() ? 'pc' : 'tv';
      const colourDescriptionPresent = bits.readBit();
      if (colourDescriptionPresent) {
        colorPrimaries = COLOR_PRIMARIES[bits.readBits(8)];
        colorTransfer = COLOR_TRANSFERS[bits.readBits(8)];
        colorSpace = H264_COLOR_SPACES[bits.readBits(8)];
      }
    }
    const chromaLocInfoPresent = bits.readBit();
    if (chromaLocInfoPresent) {
      chromaLocation = ["left", "center", "topleft", "top", "bottomleft", "bottom"][bits.readUE()];
      bits.readUE();
    }
    const timingInfoPresent = bits.readBit();
    if (timingInfoPresent && bits.bitsRemaining >= 64) {
      const numUnitsInTick = bits.readBits(32);
      const timeScale = bits.readBits(32);
      bits.readBit(); // fixed_frame_rate_flag
      if (numUnitsInTick > 0 && timeScale > 0) {
        fps = timeScale / (2 * numUnitsInTick);
      }
    }
    let hrdPresent = false;
    let delayBits = 0;
    // NAL and VCL HRD parameters have the same syntax.
    for (let kind = 0; kind < 2; kind++) {
      if (!bits.readBit()) continue;
      hrdPresent = true;
      const cpbCount = bits.readUE() + 1;
      bits.readBits(8); // bit_rate_scale, cpb_size_scale
      for (let i = 0; i < cpbCount && bits.bitsRemaining > 0; i++) {
        bits.readUE(); // bit_rate_value_minus1
        bits.readUE(); // cpb_size_value_minus1
        bits.readBit(); // cbr_flag
      }
      bits.readBits(5); // initial_cpb_removal_delay_length_minus1
      delayBits = bits.readBits(5) + 1 + bits.readBits(5) + 1;
      bits.readBits(5); // time_offset_length
    }
    if (hrdPresent) bits.readBit(); // low_delay_hrd_flag
    if (bits.readBit()) pictureTiming = { delayBits }; // pic_struct_present_flag
    if (bits.readBit()) { // bitstream_restriction_flag
      bits.readBit(); // motion_vectors_over_pic_boundaries_flag
      bits.readUE(); // max_bytes_per_pic_denom
      bits.readUE(); // max_bits_per_mb_denom
      bits.readUE(); // log2_max_mv_length_horizontal
      bits.readUE(); // log2_max_mv_length_vertical
      maxNumReorderFrames = bits.readUE();
    }
  }

  let profileName = H264_PROFILES[profileIdc] ?? `Profile ${profileIdc}`;
  if (profileIdc === 66 && (constraintFlags & 0x40) !== 0) {
    profileName = "Constrained Baseline";
  }

  const pixFmt =
    chromaFormatIdc === 0
      ? "gray"
      : chromaFormatIdc === 2
        ? bitDepthLuma > 8
          ? "yuv422p10le"
          : "yuv422p"
        : chromaFormatIdc === 3
          ? bitDepthLuma > 8
            ? "yuv444p10le"
            : "yuv444p"
          : bitDepthLuma > 8
            ? "yuv420p10le"
            : "yuv420p";

  return {
    profileIdc,
    profileName,
    constraintFlags,
    levelIdc,
    spsId,
    chromaLocation,
    chromaFormatIdc,
    pixFmt,
    bitDepthLuma,
    bitDepthChroma,
    width,
    height,
    codedWidth,
    codedHeight,
    sarWidth,
    sarHeight,
    fps,
    maxNumRefFrames,
    maxNumReorderFrames,
    colorRange,
    colorSpace,
    colorPrimaries,
    colorTransfer,
    fieldOrder: frameMbsOnlyFlag ? "progressive" : "unknown",
    pictureTiming
  };
}

export function parseAvcC(payload: Uint8Array): Mp4AvcCConfig {
  const reader = new BinaryReader(payload);
  const configurationVersion = reader.readU8();
  const profileIdc = reader.readU8();
  const profileCompatibility = reader.readU8();
  const levelIdc = reader.readU8();
  const lengthSizeMinusOne = reader.readU8() & 0x03;
  const numSps = reader.readU8() & 0x1f;
  const sps: Uint8Array[] = [];
  for (let i = 0; i < numSps; i++) {
    const len = reader.readU16BE();
    sps.push(reader.readSlice(len));
  }
  const numPps = reader.readU8();
  const pps: Uint8Array[] = [];
  for (let i = 0; i < numPps; i++) {
    const len = reader.readU16BE();
    pps.push(reader.readSlice(len));
  }

  let chromaFormatIdc: number | undefined;
  let bitDepthLumaMinus8: number | undefined;
  let bitDepthChromaMinus8: number | undefined;
  if (
    reader.remaining >= 4 &&
    (profileIdc === 100 || profileIdc === 110 || profileIdc === 122 || profileIdc === 144)
  ) {
    chromaFormatIdc = reader.readU8() & 0x03;
    bitDepthLumaMinus8 = reader.readU8() & 0x07;
    bitDepthChromaMinus8 = reader.readU8() & 0x07;
  }

  return {
    configurationVersion,
    profileIdc,
    profileCompatibility,
    levelIdc,
    lengthSizeMinusOne,
    sps,
    pps,
    chromaFormatIdc,
    bitDepthLumaMinus8,
    bitDepthChromaMinus8,
    rawBytes: payload
  };
}

export function buildAvcC(
  spsList: readonly Uint8Array[],
  ppsList: readonly Uint8Array[],
  profileIdc?: number,
  profileCompatibility?: number,
  levelIdc?: number
): Uint8Array {
  const firstSps = spsList[0];
  const pIdc = profileIdc ?? (firstSps && firstSps.length > 1 ? firstSps[1]! : 66);
  const pCompat = profileCompatibility ?? (firstSps && firstSps.length > 2 ? firstSps[2]! : 0xc0);
  const lIdc = levelIdc ?? (firstSps && firstSps.length > 3 ? firstSps[3]! : 31);

  const writer = new BinaryWriter(64);
  writer.writeU8(1); // configurationVersion
  writer.writeU8(pIdc);
  writer.writeU8(pCompat);
  writer.writeU8(lIdc);
  writer.writeU8(0xff); // 6 bits reserved (111111) + lengthSizeMinusOne = 3 (4 bytes)
  writer.writeU8(0xe0 | (spsList.length & 0x1f));
  for (const sps of spsList) {
    writer.writeU16BE(sps.byteLength);
    writer.writeBytes(sps);
  }
  writer.writeU8(ppsList.length & 0xff);
  for (const pps of ppsList) {
    writer.writeU16BE(pps.byteLength);
    writer.writeBytes(pps);
  }
  return writer.toUint8Array();
}

export function parseHvcC(payload: Uint8Array): Mp4HvcCConfig {
  const reader = new BinaryReader(payload);
  const configurationVersion = reader.readU8();
  const profileByte = reader.readU8();
  const generalProfileSpace = (profileByte >>> 6) & 0x03;
  const generalTierFlag = (profileByte >>> 5) & 0x01;
  const generalProfileIdc = profileByte & 0x1f;
  reader.skip(4); // general_profile_compatibility_flags
  reader.skip(6); // general_constraint_indicator_flags
  const generalLevelIdc = reader.readU8();
  reader.skip(2); // min_spatial_segmentation_idc
  reader.skip(1); // parallelismType
  const chromaFormatIdc = reader.readU8() & 0x03;
  const bitDepthLumaMinus8 = reader.readU8() & 0x07;
  const bitDepthChromaMinus8 = reader.readU8() & 0x07;
  reader.skip(2); // avgFrameRate
  const lengthByte = reader.readU8();
  const lengthSizeMinusOne = lengthByte & 0x03;
  const numOfArrays = reader.readU8();
  const naluArrays: {
    arrayCompleteness: number;
    nalUnitType: number;
    nalUnits: Uint8Array[];
  }[] = [];

  for (let i = 0; i < numOfArrays && !reader.eof; i++) {
    const hdr = reader.readU8();
    const arrayCompleteness = (hdr >>> 7) & 1;
    const nalUnitType = hdr & 0x3f;
    const numNalus = reader.readU16BE();
    const nalUnits: Uint8Array[] = [];
    for (let j = 0; j < numNalus && !reader.eof; j++) {
      const len = reader.readU16BE();
      nalUnits.push(reader.readSlice(len));
    }
    naluArrays.push({ arrayCompleteness, nalUnitType, nalUnits });
  }

  return {
    configurationVersion,
    generalProfileSpace,
    generalTierFlag,
    generalProfileIdc,
    generalLevelIdc,
    chromaFormatIdc,
    bitDepthLumaMinus8,
    bitDepthChromaMinus8,
    lengthSizeMinusOne,
    naluArrays,
    rawBytes: payload
  };
}

export function parseAv1C(payload: Uint8Array): Mp4Av1CConfig {
  const b0 = payload[0] ?? 0x81;
  const b1 = payload[1] ?? 0x00;
  const b2 = payload[2] ?? 0x0c;
  const seqProfile = (b1 >>> 5) & 0x07;
  const seqLevelIdx0 = b1 & 0x1f;
  const seqTier0 = (b2 >>> 7) & 0x01;
  const highBitdepth = ((b2 >>> 6) & 0x01) === 1;
  const twelveBit = ((b2 >>> 5) & 0x01) === 1;
  const monochrome = ((b2 >>> 4) & 0x01) === 1;
  const chromaSubsamplingX = (b2 >>> 3) & 0x01;
  const chromaSubsamplingY = (b2 >>> 2) & 0x01;
  void b0;
  return {
    seqProfile,
    seqLevelIdx0,
    seqTier0,
    highBitdepth,
    twelveBit,
    monochrome,
    chromaSubsamplingX,
    chromaSubsamplingY,
    configOBUs: payload.subarray(4),
    rawBytes: payload
  };
}

export function parseVpcC(payload: Uint8Array): Mp4VpcCConfig {
  // FullBox version (1) + flags (3) = 4 bytes before vpcC fields
  const offset = payload.byteLength >= 12 ? 4 : 0;
  const profile = payload[offset] ?? 0;
  const level = payload[offset + 1] ?? 10;
  const b2 = payload[offset + 2] ?? 0x80;
  const bitDepth = (b2 >>> 4) & 0x0f;
  const chromaSubsampling = (b2 >>> 1) & 0x07;
  const videoFullRangeFlag = (b2 & 0x01) === 1;
  const colourPrimaries = payload[offset + 3] ?? 2;
  const transferCharacteristics = payload[offset + 4] ?? 2;
  const matrixCoefficients = payload[offset + 5] ?? 2;
  return {
    profile,
    level,
    bitDepth: bitDepth || 8,
    chromaSubsampling,
    videoFullRangeFlag,
    colourPrimaries,
    transferCharacteristics,
    matrixCoefficients,
    rawBytes: payload
  };
}

/** Shared descriptor traversal. Only resident convenience callers retain decoder bytes. */
export function* esdsSteps(table: Mp4TableRange, retainDecoderBytes = false): Mp4SampleSteps<Omit<Mp4AudioSpecificConfig, 'rawEsdsBytes'> & { extraDataRange?: { offset: number; length: number } }> {
  let offset = table.payloadSize >= 4 ? 4 : 0;
  const skip = (length: number) => { offset = Math.min(table.payloadSize, offset + length); };
  function* read(length: number): Mp4SampleSteps<BinaryReader> {
    const size = Math.min(length, table.payloadSize - offset);
    const bytes = size ? (yield { kind: 'read', table, offset: table.payloadOffset + offset, length: size }) as Uint8Array : new Uint8Array();
    offset += size; return new BinaryReader(bytes);
  }
  let objectTypeIndication = 0x40, maxBitrate = 128000, avgBitrate = 128000;
  let decoderSpecificInfoSize = 0;
  let extraDataRange: { offset: number; length: number } | undefined;
  let decoderSpecificInfo: Uint8Array = new Uint8Array([0x12, 0x10]);
  while (offset < table.payloadSize) {
    const tag = (yield* read(1)).readU8();
    let length = 0;
    for (let i = 0; i < 4 && offset < table.payloadSize; i++) {
      const byte = (yield* read(1)).readU8(); length = (length << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    if (tag === 3) {
      skip(2); const flags = (yield* read(1)).readU8();
      if (flags & 0x80) skip(2);
      if (flags & 0x40) { const size = (yield* read(1)).readU8(); skip(size); }
      if (flags & 0x20) skip(2);
    } else if (tag === 4) {
      const config = yield* read(13);
      objectTypeIndication = config.readU8(); config.skip(4);
      maxBitrate = config.readU32BE(); avgBitrate = config.readU32BE();
    } else if (tag === 5) {
      decoderSpecificInfoSize = Math.min(length, table.payloadSize - offset);
      extraDataRange = { offset: table.payloadOffset + offset, length: decoderSpecificInfoSize };
      // Extended object type + explicit frequency + channels occupy at most 43 bits.
      decoderSpecificInfo = (yield* read(retainDecoderBytes ? length : Math.min(length, 6))).bytes;
      break;
    } else skip(length);
  }
  const asc = parseAudioSpecificConfig(decoderSpecificInfo);
  return { objectTypeIndication, audioObjectType: asc.audioObjectType, sampleRate: asc.sampleRate,
    ...(objectTypeIndication === 0x40 && asc.samplesPerFrame !== undefined ? { samplesPerFrame: asc.samplesPerFrame } : {}),
    channelCount: asc.channelCount, ...(objectTypeIndication === 0x40 && asc.channelLayout ? { channelLayout: asc.channelLayout } : {}), maxBitrate, avgBitrate, decoderSpecificInfo, decoderSpecificInfoSize, ...(extraDataRange ? { extraDataRange } : {}) };
}

export function parseEsds(payload: Uint8Array): Mp4AudioSpecificConfig {
  const steps = esdsSteps({ payloadOffset: 0, payloadSize: payload.length }, true);
  let next = steps.next();
  while (!next.done) {
    const step = next.value;
    if (step.kind !== 'read') throw new Error('Unexpected ES descriptor step');
    next = steps.next(payload.subarray(step.offset, step.offset + step.length));
  }
  const { extraDataRange: ignoredRange, ...config } = next.value;
  return { ...config, rawEsdsBytes: payload };
}

export function parseAudioSpecificConfig(asc: Uint8Array): {
  audioObjectType: number;
  sampleRate: number;
  channelCount: number;
  channelLayout?: string;
  samplesPerFrame?: number;
} {
  if (asc.byteLength < 2) {
    return { audioObjectType: 2, sampleRate: 44100, channelCount: 2 };
  }
  const bits = new BitReader(asc);
  let audioObjectType = bits.readBits(5);
  if (audioObjectType === 31) {
    audioObjectType = 32 + bits.readBits(6);
  }
  const freqIdx = bits.readBits(4);
  let sampleRate = 44100;
  if (freqIdx === 0x0f) {
    sampleRate = bits.readBits(24);
  } else if (freqIdx < AAC_SAMPLE_RATES.length) {
    sampleRate = AAC_SAMPLE_RATES[freqIdx]!;
  }
  const configuration = bits.readBits(4);
  // ISO/IEC 14496-3 channel_configuration: zero requires an in-band PCE;
  // seven describes eight channels. A count alone does not establish a layout.
  const channelCount = [0, 1, 2, 3, 4, 5, 6, 8][configuration] ?? 0;
  const channelLayout = [undefined, 'mono', 'stereo', '3.0', '4.0', '5.0', '5.1', '7.1'][configuration];
  // AAC-LC GASpecificConfig starts with frameLengthFlag. A final short packet
  // still decodes the configured transform; only an edit's priming trims it.
  const samplesPerFrame = audioObjectType === 2 && bits.bitsRemaining > 0 ? (bits.readBit() ? 960 : 1024) : undefined;
  return { audioObjectType, sampleRate, channelCount, ...(channelLayout ? { channelLayout } : {}),
    ...(samplesPerFrame === undefined ? {} : { samplesPerFrame }) };
}

export function buildAudioSpecificConfig(
  sampleRate = 44100,
  channelCount = 2,
  audioObjectType = 2,
  budget?: MediaBudgetTracker
): Uint8Array {
  let freqIdx = AAC_SAMPLE_RATES.indexOf(sampleRate);
  if (freqIdx < 0) {
    // Find closest standard AAC sample rate
    freqIdx = 4; // 44100
    for (let i = 0; i < AAC_SAMPLE_RATES.length; i++) {
      if (Math.abs(AAC_SAMPLE_RATES[i]! - sampleRate) < Math.abs(AAC_SAMPLE_RATES[freqIdx]! - sampleRate)) {
        freqIdx = i;
      }
    }
  }
  const b0 = ((audioObjectType & 0x1f) << 3) | ((freqIdx >>> 1) & 0x07);
  const b1 = ((freqIdx & 0x01) << 7) | ((channelCount & 0x0f) << 3);
  budget?.allocateMemory(2);
  return new Uint8Array([b0, b1]);
}

export function buildEsdsBox(
  sampleRate = 44100,
  channelCount = 2,
  bitrate = 128000,
  ascBytes?: Uint8Array,
  budget?: MediaBudgetTracker
): Uint8Array {
  const initialMemory = budget?.getStats().currentMemoryBytes ?? 0;
  let retainedBytes = 0;
  try {
  const asc = ascBytes ?? buildAudioSpecificConfig(sampleRate, channelCount, 2, budget);
  const writer = new BinaryWriter(64, budget);
  // FullBox version 0, flags 0
  writer.writeU32BE(0);
  // ES_Descriptor tag 0x03
  const dsiLen = asc.byteLength;
  const dcdLen = 13 + 2 + dsiLen;
  const esdLen = 3 + 2 + dcdLen + 3;
  writer.writeU8(0x03);
  writer.writeU8(esdLen);
  writer.writeU16BE(1); // ES_ID = 1
  writer.writeU8(0); // flags

  // DecoderConfigDescriptor tag 0x04
  writer.writeU8(0x04);
  writer.writeU8(dcdLen);
  writer.writeU8(0x40); // Audio ISO/IEC 14496-3 (AAC)
  writer.writeU8(0x15); // streamType = 5 (AudioStream) << 2 | 1
  writer.writeU24BE(0); // bufferSizeDB
  writer.writeU32BE(bitrate); // maxBitrate
  writer.writeU32BE(bitrate); // avgBitrate

  // DecoderSpecificInfo tag 0x05
  writer.writeU8(0x05);
  writer.writeU8(dsiLen);
  writer.writeBytes(asc);

  // SLConfigDescriptor tag 0x06
  writer.writeU8(0x06);
  writer.writeU8(1);
  writer.writeU8(0x02);

  const result = makeBox("esds", writer.toUint8Array(), budget);
  retainedBytes = result.byteLength;
  return result;
  } finally {
    if (budget) budget.releaseMemory(budget.getStats().currentMemoryBytes - initialMemory - retainedBytes);
  }
}

export function parseDOps(payload: Uint8Array): Mp4OpusConfig {
  const reader = new BinaryReader(payload);
  const version = reader.readU8();
  const outputChannelCount = reader.readU8();
  const preSkip = reader.readU16BE();
  const inputSampleRate = reader.readU32BE();
  const outputGain = reader.readI16BE();
  const channelMappingFamily = reader.readU8();
  return {
    version,
    outputChannelCount,
    preSkip,
    inputSampleRate,
    outputGain,
    channelMappingFamily,
    rawBytes: payload
  };
}

/**
 * Convert AVCC to Annex B, keeping leading metadata ahead of injected parameter sets.
 */
export function avccToAnnexB(
  sampleData: Uint8Array,
  lengthSize = 4,
  prependSpsPps?: { sps: readonly Uint8Array[]; pps: readonly Uint8Array[] },
  budget?: MediaBudgetTracker
): Uint8Array {
  if (!Number.isInteger(lengthSize) || lengthSize < 1 || lengthSize > 4) throw new Error("Invalid AVCC length size");
  let output: Uint8Array | undefined;
  // Size first so limits are enforced before allocating the exact output buffer.
  for (let pass = 0; pass < 2; pass++) {
    let position = 0;
    const append = (data: Uint8Array, parameterSet = false) => {
      budget?.checkCpu();
      const prefix = position === 0 || parameterSet ? 4 : 3;
      if (output) {
        output[position + prefix - 1] = 1;
        output.set(data, position + prefix);
      }
      position += prefix + data.byteLength;
    };
    let parameters = prependSpsPps;
    let offset = 0;
    while (offset + lengthSize <= sampleData.byteLength) {
      budget?.checkCpu();
      let naluLen = 0;
      for (let i = 0; i < lengthSize; i++) naluLen = naluLen * 256 + sampleData[offset + i]!;
      offset += lengthSize;
      if (naluLen <= 0 || offset + naluLen > sampleData.byteLength) break;
      const type = sampleData[offset]! & 31;
      if (parameters && type >= 1 && type <= 5) {
        for (const sps of parameters.sps) append(sps, true);
        for (const pps of parameters.pps) append(pps, true);
        parameters = undefined;
      }
      append(sampleData.subarray(offset, offset + naluLen), type === 7 || type === 8);
      offset += naluLen;
    }
    if (parameters) {
      for (const sps of parameters.sps) append(sps, true);
      for (const pps of parameters.pps) append(pps, true);
    }
    if (pass === 0) {
      budget?.checkOutputBytes(position);
      budget?.allocateMemory(position);
      output = new Uint8Array(position);
    }
  }
  return output!;
}

/**
 * Convert Annex-B (`00 00 00 01` or `00 00 01`) stream to AVCC 4-byte length-prefixed NAL units.
 */
export function annexBToAvcc(annexB: Uint8Array): {
  avccData: Uint8Array;
  sps: Uint8Array[];
  pps: Uint8Array[];
  isKeyframe: boolean;
} {
  const nalus: Uint8Array[] = [];
  const len = annexB.byteLength;

  function findStartCode(from: number): { pos: number; scLen: number } | null {
    for (let p = from; p + 2 < len; p++) {
      if (annexB[p] === 0 && annexB[p + 1] === 0) {
        if (annexB[p + 2] === 1) return { pos: p, scLen: 3 };
        if (p + 3 < len && annexB[p + 2] === 0 && annexB[p + 3] === 1) {
          return { pos: p, scLen: 4 };
        }
      }
    }
    return null;
  }

  let current = findStartCode(0);
  while (current !== null) {
    const start = current.pos + current.scLen;
    const next = findStartCode(start);
    const end = next ? next.pos : len;
    if (end > start) {
      nalus.push(annexB.subarray(start, end));
    }
    current = next;
  }
  const sps: Uint8Array[] = [];
  const pps: Uint8Array[] = [];
  const writer = new BinaryWriter(annexB.byteLength + 16);
  let isKeyframe = false;

  for (const nalu of nalus) {
    if (nalu.byteLength === 0) continue;
    const nalType = nalu[0]! & 0x1f;
    if (nalType === 7) {
      sps.push(nalu);
      continue;
    }
    if (nalType === 8) {
      pps.push(nalu);
      continue;
    }
    if (nalType === 9) {
      // Access unit delimiter
      continue;
    }
    if (nalType === 5) {
      isKeyframe = true;
    }
    writer.writeU32BE(nalu.byteLength);
    writer.writeBytes(nalu);
  }

  return {
    avccData: writer.toUint8Array(),
    sps,
    pps,
    isKeyframe
  };
}

/**
 * Build standard-compliant H.264 Baseline (or Main with B-frames) SPS and PPS NAL units for the given dimensions and FPS.
 */
export function buildH264SpsPps(
  width: number,
  height: number,
  fps = 30,
  maxBFrames = 0
): { sps: Uint8Array; pps: Uint8Array } {
  const mbWidth = Math.max(1, Math.ceil(width / 16));
  const mbHeight = Math.max(1, Math.ceil(height / 16));
  const paddedWidth = mbWidth * 16;
  const paddedHeight = mbHeight * 16;
  const cropRight = (paddedWidth - width) >>> 1;
  const cropBottom = (paddedHeight - height) >>> 1;

  // Build SPS RBSP
  const spsBits = new BitWriter();
  spsBits.writeBits(maxBFrames > 0 ? 77 : 66, 8); // Main permits B-slices
  spsBits.writeBits(maxBFrames > 0 ? 0 : 0xc0, 8);
  spsBits.writeBits(width > 1280 || height > 720 ? 40 : 31, 8); // level_idc
  spsBits.writeUE(0); // seq_parameter_set_id
  spsBits.writeUE(0); // log2_max_frame_num_minus4 (4 bits)
  spsBits.writeUE(0); // pic_order_cnt_type = 0
  spsBits.writeUE(maxBFrames > 0 ? 4 : 0); // 8-bit POC spans long non-reference runs
  spsBits.writeUE(4); // max_num_ref_frames = 4
  spsBits.writeBit(0); // gaps_in_frame_num_value_allowed_flag = 0
  spsBits.writeUE(mbWidth - 1);
  spsBits.writeUE(mbHeight - 1);
  spsBits.writeBit(1); // frame_mbs_only_flag = 1
  spsBits.writeBit(1); // direct_8x8_inference_flag = 1

  if (cropRight > 0 || cropBottom > 0) {
    spsBits.writeBit(1); // frame_cropping_flag = 1
    spsBits.writeUE(0); // crop_left
    spsBits.writeUE(cropRight);
    spsBits.writeUE(0); // crop_top
    spsBits.writeUE(cropBottom);
  } else {
    spsBits.writeBit(0); // frame_cropping_flag = 0
  }

  // VUI parameters with timing_info
  spsBits.writeBit(1); // vui_parameters_present_flag = 1
  spsBits.writeBit(1); // aspect_ratio_info_present_flag = 1
  spsBits.writeBits(1, 8); // aspect_ratio_idc = 1 (1:1 square pixels)
  spsBits.writeBit(0); // overscan_info_present_flag
  spsBits.writeBit(0); // video_signal_type_present_flag
  spsBits.writeBit(0); // chroma_loc_info_present_flag
  spsBits.writeBit(1); // timing_info_present_flag = 1
  const safeFps = Math.max(1, Math.round(fps));
  spsBits.writeBits(1000, 32); // num_units_in_tick
  spsBits.writeBits(safeFps * 2000, 32); // time_scale = 2 * fps * num_units_in_tick
  spsBits.writeBit(1); // fixed_frame_rate_flag = 1
  spsBits.writeBit(0); // nal_hrd_parameters_present_flag
  spsBits.writeBit(0); // vcl_hrd_parameters_present_flag
  spsBits.writeBit(0); // pic_struct_present_flag
  spsBits.writeBit(0); // bitstream_restriction_flag
  spsBits.writeRbspTrailingBits();

  const spsRbsp = escapeRbsp(spsBits.toUint8Array());
  const sps = new Uint8Array(1 + spsRbsp.byteLength);
  sps[0] = 0x67; // nal_ref_idc = 3, nal_unit_type = 7 (SPS)
  sps.set(spsRbsp, 1);

  // Build PPS RBSP
  const ppsBits = new BitWriter();
  ppsBits.writeUE(0); // pic_parameter_set_id
  ppsBits.writeUE(0); // seq_parameter_set_id
  ppsBits.writeBit(0); // entropy_coding_mode_flag = 0 (CAVLC)
  ppsBits.writeBit(0); // bottom_field_pic_order_in_frame_present_flag = 0
  ppsBits.writeUE(0); // num_slice_groups_minus1 = 0
  ppsBits.writeUE(0); // num_ref_idx_l0_default_active_minus1 = 0
  ppsBits.writeUE(0); // num_ref_idx_l1_default_active_minus1 = 0
  ppsBits.writeBit(0); // weighted_pred_flag = 0
  ppsBits.writeBits(0, 2); // weighted_bipred_idc = 0
  ppsBits.writeSE(0); // pic_init_qp_minus26 = 0
  ppsBits.writeSE(0); // pic_init_qs_minus26 = 0
  ppsBits.writeSE(0); // chroma_qp_index_offset = 0
  ppsBits.writeBit(1); // deblocking_filter_control_present_flag = 1
  ppsBits.writeBit(0); // constrained_intra_pred_flag = 0
  ppsBits.writeBit(0); // redundant_pic_cnt_present_flag = 0
  ppsBits.writeRbspTrailingBits();

  const ppsRbsp = escapeRbsp(ppsBits.toUint8Array());
  const pps = new Uint8Array(1 + ppsRbsp.byteLength);
  pps[0] = 0x68; // nal_ref_idc = 3, nal_unit_type = 8 (PPS)
  pps.set(ppsRbsp, 1);

  return { sps, pps };
}

/**
 * Encode a picture as a length-prefixed H.264 sample using I_PCM and P-skip blocks.
 * A reference buffer enables P-pictures between IDRs; maxBFrames inserts non-reference
 * B-pictures with I_PCM blocks. B-pictures need the matching Main-profile SPS.
 * Their intra blocks keep decode order equal to presentation order.
 */
export interface H264ReferenceBuffer {
  y?: Uint8Array;
  u?: Uint8Array;
  v?: Uint8Array;
}

export function encodeH264IdrFrame(
  rgba: Uint8Array,
  width: number,
  height: number,
  frameIndex = 0,
  refBuffer?: H264ReferenceBuffer,
  maxBFrames = 0
): Uint8Array {
  const mbWidth = Math.max(1, Math.ceil(width / 16));
  const mbHeight = Math.max(1, Math.ceil(height / 16));
  const paddedWidth = mbWidth * 16;
  const paddedHeight = mbHeight * 16;

  const { y: yPlane, u: uPlane, v: vPlane } = rgbaToYuv420p(rgba, width, height, paddedWidth, paddedHeight);
  const uvWidth = paddedWidth >>> 1;

  const gopPos = frameIndex % 24;
  const bFrames = Math.min(16, Math.max(0, maxBFrames));
  const isBFrame = bFrames > 0 && gopPos % (bFrames + 1) !== 0;
  const frameNum = Math.ceil(gopPos / (bFrames + 1));
  const pocBits = maxBFrames > 0 ? 8 : 4;
  if (
    refBuffer &&
    gopPos !== 0 &&
    refBuffer.y?.byteLength === yPlane.byteLength &&
    refBuffer.u?.byteLength === uPlane.byteLength &&
    refBuffer.v?.byteLength === vPlane.byteLength
  ) {
    const refY = refBuffer.y;
    const refU = refBuffer.u;
    const refV = refBuffer.v;
    const pBits = new BitWriter();
    pBits.writeUE(0); // first_mb_in_slice = 0
    pBits.writeUE(isBFrame ? 6 : 5); // all-B or all-P slice
    pBits.writeUE(0); // pic_parameter_set_id = 0
    pBits.writeBits(frameNum & 0x0f, 4); // non-reference pictures do not advance frame_num
    pBits.writeBits((gopPos * 2) & ((1 << pocBits) - 1), pocBits);
    if (isBFrame) pBits.writeBit(1); // direct_spatial_mv_pred_flag
    pBits.writeBit(0); // num_ref_idx_active_override_flag = 0
    pBits.writeBit(0); // ref_pic_list_modification_flag_l0 = 0
    pBits.writeBit(0); // B: list1 modification; P: adaptive reference marking
    pBits.writeSE(0); // slice_qp_delta = 0
    pBits.writeUE(1); // disable_deblocking_filter_idc = 1

    let skipRun = 0;
    for (let mbY = 0; mbY < mbHeight; mbY++) {
      for (let mbX = 0; mbX < mbWidth; mbX++) {
        const lumaBaseY = mbY * 16;
        const lumaBaseX = mbX * 16;
        const chromaBaseY = mbY * 8;
        const chromaBaseX = mbX * 8;
        // B-slices use I_PCM blocks, so they need no future reference or timestamp reordering.
        let unchanged = !isBFrame;
        for (let dy = 0; dy < 16 && unchanged; dy++) {
          const ro = (lumaBaseY + dy) * paddedWidth + lumaBaseX;
          for (let dx = 0; dx < 16; dx++) {
            if (yPlane[ro + dx] !== refY[ro + dx]) {
              unchanged = false;
              break;
            }
          }
        }
        for (let dy = 0; dy < 8 && unchanged; dy++) {
          const ro = (chromaBaseY + dy) * uvWidth + chromaBaseX;
          for (let dx = 0; dx < 8; dx++) {
            if (uPlane[ro + dx] !== refU[ro + dx] || vPlane[ro + dx] !== refV[ro + dx]) {
              unchanged = false;
              break;
            }
          }
        }
        if (unchanged) {
          skipRun++;
        } else {
          pBits.writeUE(skipRun);
          skipRun = 0;
          pBits.writeUE(isBFrame ? 48 : 30); // I_PCM inside B/P-slice
          pBits.alignWithZeroBits();
          for (let dy = 0; dy < 16; dy++) {
            const ro = (lumaBaseY + dy) * paddedWidth + lumaBaseX;
            for (let dx = 0; dx < 16; dx++) {
              pBits.writeBits(yPlane[ro + dx]!, 8);
            }
          }
          for (let dy = 0; dy < 8; dy++) {
            const ro = (chromaBaseY + dy) * uvWidth + chromaBaseX;
            for (let dx = 0; dx < 8; dx++) {
              pBits.writeBits(uPlane[ro + dx]!, 8);
            }
          }
          for (let dy = 0; dy < 8; dy++) {
            const ro = (chromaBaseY + dy) * uvWidth + chromaBaseX;
            for (let dx = 0; dx < 8; dx++) {
              pBits.writeBits(vPlane[ro + dx]!, 8);
            }
          }
        }
      }
    }
    if (skipRun > 0) {
      pBits.writeUE(skipRun);
    }
    pBits.writeRbspTrailingBits();
    const pRaw = pBits.toUint8Array();
    const pEscaped = escapeRbsp(pRaw);
    detachBytesBuffer(pRaw);
    const pLen = 1 + pEscaped.byteLength;
    const pAvcc = new Uint8Array(4 + pLen);
    new DataView(pAvcc.buffer).setUint32(0, pLen, false);
    pAvcc[4] = isBFrame ? 0x01 : 0x61; // B pictures are not references
    pAvcc.set(pEscaped, 5);
    detachBytesBuffer(pEscaped);
    if (isBFrame) {
      detachBytesBuffer(yPlane);
      detachBytesBuffer(uPlane);
      detachBytesBuffer(vPlane);
    } else {
      detachBytesBuffer(refY);
      detachBytesBuffer(refU);
      detachBytesBuffer(refV);
      refBuffer.y = yPlane;
      refBuffer.u = uPlane;
      refBuffer.v = vPlane;
    }
    return pAvcc;
  }

  if (refBuffer) {
    detachBytesBuffer(refBuffer.y);
    detachBytesBuffer(refBuffer.u);
    detachBytesBuffer(refBuffer.v);
    refBuffer.y = yPlane;
    refBuffer.u = uPlane;
    refBuffer.v = vPlane;
  }

  const bits = new BitWriter();
  // Slice header for IDR I-slice
  bits.writeUE(0); // first_mb_in_slice = 0
  bits.writeUE(7); // slice_type = 7 (I-slice)
  bits.writeUE(0); // pic_parameter_set_id = 0
  bits.writeBits(0, 4); // frame_num = 0 (ISO 14496-10 §7.4.3: IDR picture shall have frame_num = 0)
  bits.writeUE(frameIndex & 0x7fff); // idr_pic_id
  bits.writeBits(0, pocBits); // pic_order_cnt_lsb = 0
  bits.writeBit(0); // no_output_of_prior_pics_flag = 0
  bits.writeBit(0); // long_term_reference_flag = 0
  bits.writeSE(0); // slice_qp_delta = 0
  bits.writeUE(1); // disable_deblocking_filter_idc = 1

  // Macroblock data (`I_PCM` mb_type = 25)
  for (let mbY = 0; mbY < mbHeight; mbY++) {
    for (let mbX = 0; mbX < mbWidth; mbX++) {
      bits.writeUE(25); // mb_type = 25 (I_PCM)
      bits.alignWithZeroBits(); // pcm_alignment_zero_bit

      // 16x16 Luma samples
      const lumaBaseY = mbY * 16;
      const lumaBaseX = mbX * 16;
      for (let dy = 0; dy < 16; dy++) {
        const rowOffset = (lumaBaseY + dy) * paddedWidth + lumaBaseX;
        for (let dx = 0; dx < 16; dx++) {
          bits.writeBits(yPlane[rowOffset + dx]!, 8);
        }
      }

      // 8x8 Cb (U) samples
      const chromaBaseY = mbY * 8;
      const chromaBaseX = mbX * 8;
      for (let dy = 0; dy < 8; dy++) {
        const rowOffset = (chromaBaseY + dy) * uvWidth + chromaBaseX;
        for (let dx = 0; dx < 8; dx++) {
          bits.writeBits(uPlane[rowOffset + dx]!, 8);
        }
      }

      // 8x8 Cr (V) samples
      for (let dy = 0; dy < 8; dy++) {
        const rowOffset = (chromaBaseY + dy) * uvWidth + chromaBaseX;
        for (let dx = 0; dx < 8; dx++) {
          bits.writeBits(vPlane[rowOffset + dx]!, 8);
        }
      }
    }
  }

  if (!refBuffer) {
    detachBytesBuffer(yPlane);
    detachBytesBuffer(uPlane);
    detachBytesBuffer(vPlane);
  }
  bits.writeRbspTrailingBits();
  const rawRbsp = bits.toUint8Array();
  const escapedRbsp = escapeRbsp(rawRbsp);
  detachBytesBuffer(rawRbsp);
  const naluLength = 1 + escapedRbsp.byteLength;
  const avcc = new Uint8Array(4 + naluLength);
  const view = new DataView(avcc.buffer);
  view.setUint32(0, naluLength, false);
  avcc[4] = 0x65; // nal_ref_idc = 3, nal_unit_type = 5 (IDR slice)
  avcc.set(escapedRbsp, 5);
  detachBytesBuffer(escapedRbsp);
  return avcc;
}

/**
 * Decode an H.264 AVCC or Annex-B sample into an RGBA image buffer (`width * height * 4`).
 * Supply SPS/PPS configuration for external access units. Use decodeH264Samples for
 * inter-predicted streams and delayed B frames. The legacy reference buffer supports
 * only the synthetic encoder's I_PCM/P-skip subset; unsupported data is rejected.
 */
export function decodeH264FrameToRgba(
  sampleData: Uint8Array,
  width: number,
  height: number,
  lengthSize = 4,
  refBuffer?: H264ReferenceBuffer,
  configuration?: Mp4AvcCConfig
): Uint8Array {
  if (configuration || !refBuffer) {
    const synthetic = buildH264SpsPps(width, height);
    const parameters = configuration ?? { sps: [synthetic.sps], pps: [synthetic.pps] };
    const isAnnexB = sampleData[0] === 0 && sampleData[1] === 0 &&
      (sampleData[2] === 1 || (sampleData[2] === 0 && sampleData[3] === 1));
    const converted = isAnnexB ? annexBToAvcc(sampleData).avccData : sampleData;
    const packet = avccToAnnexB(converted, isAnnexB ? 4 : lengthSize, parameters);
    const pictures = [...decodeH264([{ data: packet, pts: 0, dts: 0, duration: 1 }], new Uint8Array(), Math.ceil(width / 16) * Math.ceil(height / 16) * 256)];
    const picture = pictures[0];
    if (pictures.length !== 1 || !picture || picture.width !== width || picture.height !== height) {
      throw new Error("H.264 access unit did not produce the requested frame; decode the complete stream with decodeH264Samples");
    }
    return picture.data;
  }
  const mbWidth = Math.max(1, Math.ceil(width / 16));
  const mbHeight = Math.max(1, Math.ceil(height / 16));
  const paddedWidth = mbWidth * 16;
  const paddedHeight = mbHeight * 16;
  const uvWidth = paddedWidth >>> 1;
  const uvHeight = paddedHeight >>> 1;

  // Locate slice NALU (type 5 IDR or type 1 non-IDR)
  let sliceNalu: Uint8Array | undefined;
  let offset = 0;
  while (offset + lengthSize <= sampleData.byteLength) {
    let len = 0;
    for (let i = 0; i < lengthSize; i++) {
      len = len * 256 + sampleData[offset + i]!;
    }
    offset += lengthSize;
    if (len <= 0 || offset + len > sampleData.byteLength) break;
    const nalu = sampleData.subarray(offset, offset + len);
    const nalType = nalu[0]! & 0x1f;
    if (nalType === 5 || nalType === 1) {
      sliceNalu = nalu;
      break;
    }
    offset += len;
  }

  if (!sliceNalu && sampleData.byteLength > 4) {
    const converted = annexBToAvcc(sampleData);
    if (converted.avccData.byteLength > 4) {
      return decodeH264FrameToRgba(converted.avccData, width, height, 4);
    }
  }

  const yPlane = new Uint8Array(paddedWidth * paddedHeight);
  const uPlane = new Uint8Array(uvWidth * uvHeight);
  const vPlane = new Uint8Array(uvWidth * uvHeight);
  if (
    refBuffer &&
    refBuffer.y?.byteLength === yPlane.byteLength &&
    refBuffer.u?.byteLength === uPlane.byteLength &&
    refBuffer.v?.byteLength === vPlane.byteLength
  ) {
    yPlane.set(refBuffer.y);
    uPlane.set(refBuffer.u);
    vPlane.set(refBuffer.v);
  } else {
    yPlane.fill(16);
    uPlane.fill(128);
    vPlane.fill(128);
  }

  if (sliceNalu && sliceNalu.byteLength > 1) {
    const nalType = sliceNalu[0]! & 0x1f;
    const nalRefIdc = (sliceNalu[0]! >>> 5) & 0x03;
    const rbsp = unescapeRbsp(sliceNalu.subarray(1));
    const bits = new BitReader(rbsp);

    const firstMb = bits.readUE();
    const sliceType = bits.readUE();
    bits.readUE(); // pic_parameter_set_id
    bits.readBits(4); // frame_num
    if (nalType === 5) {
      bits.readUE(); // idr_pic_id
    }
    bits.readBits(4); // pic_order_cnt_lsb
    if (sliceType === 0 || sliceType === 5) {
      const numRefOverride = bits.readBit();
      if (numRefOverride) bits.readUE();
      const refPicListMod = bits.readBit();
      if (refPicListMod) {
        while (bits.bitsRemaining > 0 && bits.readUE() !== 3) {
          bits.readUE();
        }
      }
    }
    if (nalType === 5) {
      bits.readBit(); // no_output_of_prior_pics_flag
      bits.readBit(); // long_term_reference_flag
    } else if (nalRefIdc !== 0) {
      const adaptive = bits.readBit();
      if (adaptive) {
        while (bits.bitsRemaining > 0 && bits.readUE() !== 0) {
          bits.readUE();
        }
      }
    }
    bits.readSE(); // slice_qp_delta
    bits.readUE(); // disable_deblocking_filter_idc

    let decodedMbs = 0;
    if (firstMb === 0 && (sliceType === 2 || sliceType === 7)) {
      for (let mbY = 0; mbY < mbHeight && bits.bitsRemaining >= 8; mbY++) {
        for (let mbX = 0; mbX < mbWidth && bits.bitsRemaining >= 8; mbX++) {
          const mbType = bits.readUE();
          if (mbType === 25) {
            bits.alignToByte();
            const lumaBaseY = mbY * 16;
            const lumaBaseX = mbX * 16;
            for (let dy = 0; dy < 16; dy++) {
              const rowOffset = (lumaBaseY + dy) * paddedWidth + lumaBaseX;
              for (let dx = 0; dx < 16; dx++) {
                yPlane[rowOffset + dx] = bits.readBits(8);
              }
            }
            const chromaBaseY = mbY * 8;
            const chromaBaseX = mbX * 8;
            for (let dy = 0; dy < 8; dy++) {
              const rowOffset = (chromaBaseY + dy) * uvWidth + chromaBaseX;
              for (let dx = 0; dx < 8; dx++) {
                uPlane[rowOffset + dx] = bits.readBits(8);
              }
            }
            for (let dy = 0; dy < 8; dy++) {
              const rowOffset = (chromaBaseY + dy) * uvWidth + chromaBaseX;
              for (let dx = 0; dx < 8; dx++) {
                vPlane[rowOffset + dx] = bits.readBits(8);
              }
            }
            decodedMbs++;
          } else {
            break;
          }
        }
      }
    } else if (firstMb === 0 && (sliceType === 0 || sliceType === 5)) {
      const totalMbs = mbWidth * mbHeight;
      let mbAddr = 0;
      while (mbAddr < totalMbs && bits.bitsRemaining > 0) {
        const skipRun = bits.readUE();
        mbAddr += skipRun;
        decodedMbs += skipRun;
        if (mbAddr >= totalMbs || bits.bitsRemaining < 8) break;
        const mbType = bits.readUE();
        if (mbType === 30) {
          bits.alignToByte();
          const mbY = Math.floor(mbAddr / mbWidth);
          const mbX = mbAddr % mbWidth;
          const lumaBaseY = mbY * 16;
          const lumaBaseX = mbX * 16;
          for (let dy = 0; dy < 16; dy++) {
            const rowOffset = (lumaBaseY + dy) * paddedWidth + lumaBaseX;
            for (let dx = 0; dx < 16; dx++) {
              yPlane[rowOffset + dx] = bits.readBits(8);
            }
          }
          const chromaBaseY = mbY * 8;
          const chromaBaseX = mbX * 8;
          for (let dy = 0; dy < 8; dy++) {
            const rowOffset = (chromaBaseY + dy) * uvWidth + chromaBaseX;
            for (let dx = 0; dx < 8; dx++) {
              uPlane[rowOffset + dx] = bits.readBits(8);
            }
          }
          for (let dy = 0; dy < 8; dy++) {
            const rowOffset = (chromaBaseY + dy) * uvWidth + chromaBaseX;
            for (let dx = 0; dx < 8; dx++) {
              vPlane[rowOffset + dx] = bits.readBits(8);
            }
          }
          mbAddr++;
          decodedMbs++;
        } else {
          break;
        }
      }
    }

    if (decodedMbs !== mbWidth * mbHeight) {
      throw new Error("Unsupported or truncated H.264 reference-buffer sample; use decodeH264Samples with SPS/PPS");
    }
    refBuffer.y = yPlane;
    refBuffer.u = uPlane;
    refBuffer.v = vPlane;
  } else {
    throw new Error("H.264 sample contains no slice");
  }

  const fullRgba = yuv420pToRgba(yPlane, uPlane, vPlane, paddedWidth, paddedHeight);
  if (paddedWidth === width && paddedHeight === height) {
    return fullRgba;
  }
  const cropped = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcStart = y * paddedWidth * 4;
    cropped.set(fullRgba.subarray(srcStart, srcStart + width * 4), y * width * 4);
  }
  return cropped;
}

/**
 * Create a valid silent AAC-LC raw frame (1024 samples) that decodes cleanly in native `ffmpeg`.
 */
export function createSilentAacFrame(channels = 2): Uint8Array {
  // Minimal valid AAC-LC raw_data_block:
  // Stereo CPE (ID_CPE = 1, element_instance_tag = 0, common_window = 0, individual_channel_stream x2, ID_END = 7)
  // Mono SCE (ID_SCE = 0, element_instance_tag = 0, ics_info, section_data, scale_factor_data, ID_END = 7)
  if (channels === 1) {
    return new Uint8Array([0x01, 0x40, 0x20, 0x07, 0xf6, 0x00, 0x00]);
  }
  return new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);
}

/**
 * Wrap a raw AAC frame in a 7-byte ADTS header.
 */
export function wrapAdtsFrame(
  rawAac: Uint8Array,
  sampleRate = 44100,
  channels = 2
): Uint8Array {
  let freqIdx = AAC_SAMPLE_RATES.indexOf(sampleRate);
  if (freqIdx < 0) freqIdx = 4;
  const frameLength = 7 + rawAac.byteLength;
  const adts = new Uint8Array(frameLength);
  adts[0] = 0xff;
  adts[1] = 0xf1; // MPEG-4, Layer 0, no CRC
  adts[2] = ((2 - 1) << 6) | ((freqIdx & 0x0f) << 2) | ((channels >>> 2) & 0x01);
  adts[3] = ((channels & 0x03) << 6) | ((frameLength >>> 11) & 0x03);
  adts[4] = (frameLength >>> 3) & 0xff;
  adts[5] = ((frameLength & 0x07) << 5) | 0x1f;
  adts[6] = 0xfc;
  adts.set(rawAac, 7);
  return adts;
}

/**
 * Parse ADTS frames and AudioSpecificConfig parameters, optionally retaining packet headers.
 */
export function parseAdtsStream(bytes: Uint8Array, keepHeaders = false): {
  frames: Uint8Array[];
  sampleRate: number;
  channels: number;
  audioObjectType: number;
} {
  const frames: Uint8Array[] = [];
  let sampleRate = 44100;
  let channels = 2;
  let audioObjectType = 2;
  let offset = 0;

  while (offset + 7 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff || (bytes[offset + 1]! & 0xf0) !== 0xf0) {
      offset++;
      continue;
    }
    const protectionAbsent = bytes[offset + 1]! & 0x01;
    audioObjectType = ((bytes[offset + 2]! >>> 6) & 0x03) + 1;
    const freqIdx = (bytes[offset + 2]! >>> 2) & 0x0f;
    if (freqIdx < AAC_SAMPLE_RATES.length) {
      sampleRate = AAC_SAMPLE_RATES[freqIdx]!;
    }
    channels =
      ((bytes[offset + 2]! & 0x01) << 2) | ((bytes[offset + 3]! >>> 6) & 0x03);
    const frameLength =
      ((bytes[offset + 3]! & 0x03) << 11) |
      (bytes[offset + 4]! << 3) |
      ((bytes[offset + 5]! >>> 5) & 0x07);
    const headerSize = protectionAbsent ? 7 : 9;
    if (frameLength <= headerSize || offset + frameLength > bytes.byteLength) {
      break;
    }
    frames.push(bytes.subarray(offset + (keepHeaders ? 0 : headerSize), offset + frameLength));
    offset += frameLength;
  }

  return { frames, sampleRate, channels: channels || 2, audioObjectType };
}
