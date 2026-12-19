import { id3HeaderSize, flacFormatTagName } from "@poe-code/audio-ast";
import type { Mp4Chapter } from "../types.js";

export function flacChapters(tags: Record<string, string>, duration: number): Mp4Chapter[] {
  const chapters: Mp4Chapter[] = [];
  for (const [key, value] of Object.entries(tags)) {
    if (key.length !== 10 || !key.startsWith("CHAPTER")) continue;
    const digits = key.slice(7);
    if (![...digits].every(char => char >= "0" && char <= "9")) continue;
    const parts = value.split(":");
    if (parts.length !== 3 || parts.some(part => !part.trim() || !Number.isFinite(Number(part)))) continue;
    const start = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
    if (start < 0) continue;
    const title = tags[`${key}NAME`];
    chapters.push({ id: Number(digits), timescale: 1000, startTimeSeconds: start,
      endTimeSeconds: duration, title: title ?? "", tags: title === undefined ? {} : { title } });
    delete tags[key];
    delete tags[`${key}NAME`];
  }
  const chronological = chapters.map((chapter, index) => ({ chapter, index }))
    .sort((a, b) => a.chapter.startTimeSeconds - b.chapter.startTimeSeconds);
  for (const [position, { chapter, index }] of chronological.entries()) {
    chapters[index] = { ...chapter, endTimeSeconds: chronological[position + 1]?.chapter.startTimeSeconds ?? duration };
  }
  return chapters;
}

/** FLAC frame boundaries require both header CRC-8 and preceding frame CRC-16. */
function checksum(value: number, byte: number, width: number, polynomial: number): number {
  value ^= byte << (width - 8);
  for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value & (1 << (width - 1)) ? polynomial : 0);
  return value & ((1 << width) - 1);
}

export function frameHeader(bytes: Uint8Array, start: number): { duration: number; number: number; variable: boolean; headerSize: number } | undefined {
  if (bytes[start] !== 255 || (bytes[start + 1]! & 254) !== 248 || (bytes[start + 3]! & 1)) return;
  const block = bytes[start + 2]! >>> 4, rate = bytes[start + 2]! & 15;
  if (!block || rate === 15 || bytes[start + 3]! >>> 4 > 10) return;
  let pos = start + 4, number = bytes[pos++]!;
  if (number >= 128) {
    let tails = 0, mask = 128;
    while (number & mask) { tails++; mask >>>= 1; }
    if (tails < 2 || tails > 7) return;
    number &= mask - 1;
    for (let i = 1; i < tails; i++) {
      const byte = bytes[pos++]!;
      if ((byte & 192) !== 128) return;
      number = number * 64 + (byte & 63);
    }
  }
  let duration = block === 1 ? 192 : block < 6 ? 576 * 2 ** (block - 2) : 256 * 2 ** (block - 8);
  if (block === 6) duration = bytes[pos++]! + 1;
  if (block === 7) { duration = bytes[pos]! * 256 + bytes[pos + 1]! + 1; pos += 2; }
  pos += rate === 12 ? 1 : rate >= 13 ? 2 : 0;
  if (pos >= bytes.length) return;
  let crc = 0;
  for (let i = start; i <= pos; i++) crc = checksum(crc, bytes[i]!, 8, 7);
  if (crc) return;
  return { duration, number, headerSize: pos + 1 - start, variable: !!(bytes[start + 1]! & 1) };
}

/** Decode comment payloads incrementally; never retain the encoded metadata block. */
class FlacComments {
  readonly tags = new Map<string, [string, string[]]>();
  readonly chapters: Record<string, string> = {};
  hasReplayGain = false;
  private state: "vendorLength" | "vendor" | "count" | "length" | "comment" = "vendorLength";
  private integer = 0;
  private integerBytes = 0;
  private count = 0;
  private left = 0;
  private invalid = false;
  private readonly buffer = new Uint8Array(4096);
  private used = 0;
  private decoder = new TextDecoder();
  private name = "";
  private folded = "";
  private value = "";
  private separated = false;

  constructor(private remaining: number) {}

  private decode(final: boolean): void {
    const text = this.decoder.decode(this.buffer.subarray(0, this.used), { stream: !final });
    this.used = 0;
    if (this.separated) { this.value += text; return; }
    const split = text.indexOf("="), name = split < 0 ? text : text.slice(0, split);
    this.name += name;
    this.folded += name.toUpperCase();
    if (split >= 0) { this.separated = true; this.value = text.slice(split + 1); }
  }

  push(byte: number): void {
    this.remaining--;
    if (this.invalid) return;
    if (this.state === "vendor") {
      if (--this.left === 0) this.state = "count";
      return;
    }
    if (this.state === "comment") {
      this.buffer[this.used++] = byte;
      this.left--;
      if (this.used === this.buffer.length || !this.left) this.decode(!this.left);
      if (this.left) return;
      if (this.separated && this.name) {
        const previous = this.tags.get(this.folded)?.[1];
        if (previous?.[0]) { previous.push(this.value); this.tags.set(this.folded, [this.name, previous]); }
        else this.tags.set(this.folded, [this.name, [this.value]]);
        if (this.folded.startsWith("CHAPTER")) {
          const previous = this.chapters[this.folded];
          this.chapters[this.folded] = previous ? `${previous}\n${this.value}` : this.value;
        }
        if (this.folded === "REPLAYGAIN_TRACK_GAIN" || this.folded === "REPLAYGAIN_ALBUM_GAIN") this.hasReplayGain = true;
      }
      this.state = "length";
      return;
    }
    if (this.state === "length" && !this.count) { this.invalid = true; return; }
    this.integer += byte * 2 ** (8 * this.integerBytes++);
    if (this.integerBytes < 4) return;
    const value = this.integer;
    this.integer = 0; this.integerBytes = 0;
    if (this.state === "count") {
      this.count = value;
      this.invalid = value > this.remaining / 4;
      this.state = "length";
    } else {
      this.left = value;
      this.invalid = value > this.remaining;
      if (this.state === "vendorLength") this.state = value ? "vendor" : "count";
      else {
        this.count--;
        this.state = value ? "comment" : "length";
        this.decoder = new TextDecoder();
        this.name = ""; this.folded = ""; this.value = ""; this.separated = false;
      }
    }
  }

  get complete(): boolean {
    return !this.invalid && !this.remaining && this.state === "length" && !this.count && !this.integerBytes;
  }
}

export class FlacFrameScanner {
  readonly header = new Uint8Array(42);
  readonly pictureBlocks: Uint8Array[] = [];
  hasReplayGain = false;
  readonly tags: Record<string, string> = {};
  private metadataBlock: Uint8Array | undefined;
  private comments: FlacComments | undefined;
  private commentsStart = 0;
  private readonly chapterTags: Record<string, string> = {};
  private readonly cueBlocks: Uint8Array[] = [];
  readonly packets: { pts: number; duration: number; size: number; pos: number }[] = [];
  size = 0;
  private pending = new Uint8Array();
  private offset = 0;
  private metadataEnd = 4;
  private prefix: number | undefined;
  private audio = false;
  private lastMetadata = false;
  private crc = 0;
  private frame: { pts: number; duration: number; pos: number } | undefined;
  private fixedBlockSize = 0;

  chapters(sampleRate: number): Mp4Chapter[] {
    const chapters: Mp4Chapter[] = [];
    for (const block of this.cueBlocks) {
      if (block.length < 400 || this.offset < this.metadataEnd) throw new Error("Truncated FLAC CUESHEET");
      const view = new DataView(block.buffer, block.byteOffset, block.length);
      let offset = 400;
      for (let index = 0; index < block[399]!; index++) {
        if (offset + 36 > block.length) throw new Error("Truncated FLAC CUESHEET track");
        const sample = Number(view.getBigUint64(offset));
        if (!Number.isSafeInteger(sample)) throw new Error("FLAC CUESHEET offset exceeds safe integer range");
        const previous = chapters.at(-1);
        if (previous) chapters[chapters.length - 1] = { ...previous, endTimeSeconds: sample / sampleRate };
        // The final track is the lead-out (170 for CD sheets), not a chapter.
        if (index + 1 < block[399]!) {
          const isrc = block.subarray(offset + 9, offset + 21);
          const title = new TextDecoder().decode(isrc.subarray(0, isrc.indexOf(0) < 0 ? 12 : isrc.indexOf(0)));
          chapters.push({ id: block[offset + 8]!, timescale: sampleRate, timeBase: { numerator: 1, denominator: sampleRate },
            startTimeSeconds: sample / sampleRate, endTimeSeconds: sample / sampleRate,
            title, tags: { title } });
        }
        offset += 36 + block[offset + 35]! * 12;
        if (offset > block.length) throw new Error("Truncated FLAC CUESHEET indices");
      }
    }
    const samples = Number(new DataView(this.header.buffer).getBigUint64(18) & 0xfffffffffn);
    return [...chapters, ...flacChapters({ ...this.chapterTags }, samples / sampleRate)];
  }

  push(chunk: Uint8Array, final = false): void {
    this.size += chunk.length;
    let bytes = chunk;
    if (this.pending.length) {
      bytes = new Uint8Array(this.pending.length + chunk.length);
      bytes.set(this.pending); bytes.set(chunk, this.pending.length);
    }
    let pos = 0;
    const end = final ? bytes.length : Math.max(0, bytes.length - 16);
    for (; pos < end; pos++, this.offset++) {
      if (this.prefix === undefined) {
        if (bytes.length - pos < 10 && !final) break;
        this.prefix = id3HeaderSize(bytes.subarray(pos));
        this.metadataEnd = this.prefix + 4;
      }
      if (this.offset < this.prefix) continue;
      if (this.offset < this.prefix + 42) this.header[this.offset - this.prefix] = bytes[pos]!;
      if (!this.audio) {
        if (this.offset < this.metadataEnd) {
          if (this.metadataBlock) this.metadataBlock[this.metadataBlock.length - (this.metadataEnd - this.offset)] = bytes[pos]!;
          if (this.comments && this.offset >= this.commentsStart) {
            this.comments.push(bytes[pos]!);
            if (this.offset + 1 === this.metadataEnd) {
              if (this.comments.complete) {
                const converted = new Map<string, [string, string]>();
                for (const [folded, [key, values]] of this.comments.tags) {
                  const name = folded.length <= 12 ? flacFormatTagName(key) : key;
                  converted.set(name === key ? folded : name.toUpperCase(), [name, values.join(";")]);
                }
                Object.assign(this.tags, Object.fromEntries(converted.values()));
                Object.assign(this.chapterTags, this.comments.chapters);
                this.hasReplayGain ||= this.comments.hasReplayGain;
              }
              this.comments = undefined;
            }
          }
          continue;
        }
        this.metadataBlock = undefined;
        this.comments = undefined;
        if (!this.lastMetadata) {
          if (pos + 4 > bytes.length) break;
          this.lastMetadata = !!(bytes[pos]! & 128);
          this.metadataEnd = this.offset + 4 + bytes[pos + 1]! * 65536 + bytes[pos + 2]! * 256 + bytes[pos + 3]!;
          const type = bytes[pos]! & 127;
          if (type === 4) {
            this.commentsStart = this.offset + 4;
            this.comments = new FlacComments(this.metadataEnd - this.commentsStart);
          } else if (type === 6 || type === 5) {
            this.metadataBlock = new Uint8Array(this.metadataEnd - this.offset);
            this.metadataBlock[0] = type;
            (type === 6 ? this.pictureBlocks : this.cueBlocks).push(this.metadataBlock);
          }
          continue;
        }
        this.audio = true;
      }
      if (!this.frame || this.crc === 0) {
        const header = frameHeader(bytes, pos);
        if (header) {
          if (this.frame) this.packets.push({ ...this.frame, size: this.offset - this.frame.pos });
          this.fixedBlockSize ||= header.duration;
          this.frame = { pts: header.variable ? header.number : header.number * this.fixedBlockSize,
            duration: header.duration, pos: this.offset };
          this.crc = 0;
        }
      }
      if (this.frame) this.crc = checksum(this.crc, bytes[pos]!, 16, 0x8005);
    }
    this.pending = bytes.slice(pos);
    if (final && this.frame && this.crc === 0) {
      this.packets.push({ ...this.frame, size: this.offset - this.frame.pos });
      this.frame = undefined;
    }
  }
}
