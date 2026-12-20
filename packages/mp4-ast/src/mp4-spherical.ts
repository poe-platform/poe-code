import { BinaryReader } from './binary.js';
import type { MediaCodecDescription } from './types.js';

/** The sv3d hierarchy has four fixed headers. Skip the unbounded metadata source string. */
export function* mp4SphericalSteps(size: number): Generator<{ offset: number; length: number }, MediaCodecDescription['mp4Spherical'], Uint8Array> {
  if (size < 12) throw new Error('Invalid MP4 spherical video header');
  let reader = new BinaryReader(yield { offset: 0, length: 12 });
  const headerSize = reader.readU32BE();
  if (headerSize <= 12 || headerSize > size) throw new Error('Invalid MP4 spherical video header');
  if (reader.readFourCC() !== 'svhd' || reader.readU8() !== 0) return;

  if (size - headerSize < 8) throw new Error('Invalid MP4 projection box');
  reader = new BinaryReader(yield { offset: headerSize, length: 8 });
  const projectionSize = reader.readU32BE();
  if (projectionSize < 8 || projectionSize > size - headerSize) throw new Error('Invalid MP4 projection box');
  if (reader.readFourCC() !== 'proj') return;
  const end = headerSize + projectionSize, poseOffset = headerSize + 8;
  if (end - poseOffset < 24) throw new Error('Invalid MP4 projection header');
  reader = new BinaryReader(yield { offset: poseOffset, length: 24 });
  const poseSize = reader.readU32BE();
  if (poseSize < 24 || poseSize > end - poseOffset) throw new Error('Invalid MP4 projection header');
  if (reader.readFourCC() !== 'prhd' || reader.readU8() !== 0) return;
  reader.skip(3);
  const yaw = reader.readI32BE(), pitch = reader.readI32BE(), roll = reader.readI32BE();

  const offset = poseOffset + poseSize;
  if (end - offset < 12) throw new Error('Invalid MP4 projection data');
  reader = new BinaryReader(yield { offset, length: 12 });
  const dataSize = reader.readU32BE(), type = reader.readFourCC();
  if (dataSize < 12 || dataSize > end - offset) throw new Error('Invalid MP4 projection data');
  if (reader.readU8() !== 0 || type !== 'cbmp' && type !== 'equi') return;
  const length = type === 'cbmp' ? 8 : 16;
  if (dataSize - 12 < length) throw new Error('Invalid MP4 projection data');
  reader = new BinaryReader(yield { offset: offset + 12, length });
  if (type === 'cbmp') {
    if (reader.readU32BE() !== 0) return;
    return { projection: 'cubemap', yaw, pitch, roll, padding: reader.readU32BE() };
  }
  const top = reader.readU32BE(), bottom = reader.readU32BE(), left = reader.readU32BE(), right = reader.readU32BE();
  if (top + bottom >= 0xffffffff || left + right >= 0xffffffff) throw new Error('Invalid MP4 projection bounds');
  return { projection: 'equirectangular', yaw, pitch, roll, bounds: { top, bottom, left, right } };
}
