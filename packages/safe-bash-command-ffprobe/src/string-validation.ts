import { yieldTurn } from "safe-bash-contracts/yield";
import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { parseWriterOptions } from "./writer-options.js";

/** Keep malformed bytes as unpaired low surrogates until the writer chooses a policy. */
export class ProbeTextDecoder {
  private pending = new Uint8Array(0);
  private first = true;
  constructor(private readonly ignoreBOM = false) {}
  decode(input: Uint8Array = new Uint8Array(0), options: { stream?: boolean } = {}): string {
    const bytes = new Uint8Array(this.pending.length + input.length);
    bytes.set(this.pending); bytes.set(input, this.pending.length); this.pending = new Uint8Array(0);
    let text = "";
    for (let at = 0; at < bytes.length;) {
      const first = bytes[at]!;
      const width = first < 128 ? 1 : first >= 0xc2 && first <= 0xdf ? 2
        : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
      let valid = width > 0;
      for (let i = 1; valid && i < width && at + i < bytes.length; i++) {
        const byte = bytes[at + i]!;
        valid = byte >= 0x80 && byte <= 0xbf && !(i === 1 && (
          first === 0xe0 && byte < 0xa0 || first === 0xed && byte >= 0xa0 ||
          first === 0xf0 && byte < 0x90 || first === 0xf4 && byte >= 0x90));
      }
      if (valid && at + width > bytes.length) {
        if (options.stream) { this.pending = bytes.slice(at); break; }
        valid = false;
      }
      let code = valid ? width === 1 ? first : first & (0x7f >> width) : 0xdc00 + first;
      if (valid) for (let i = 1; i < width; i++) code = code * 64 + (bytes[at + i]! & 63);
      if (!this.first || this.ignoreBOM || code !== 0xfeff) text += String.fromCodePoint(code);
      this.first = false; at += valid ? width : 1;
    }
    return text;
  }
}

export function encodeProbeText(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 3), encoder = new TextEncoder();
  let at = 0, start = 0, offset = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (code >= 0xdc80 && code <= 0xdcff) {
      at += encoder.encodeInto(text.slice(start, offset), bytes.subarray(at)).written;
      bytes[at++] = code - 0xdc00; start = offset + 1;
    }
    offset += character.length;
  }
  at += encoder.encodeInto(text.slice(start), bytes.subarray(at)).written;
  return bytes.subarray(0, at);
}

/** JSON escaping must leave surrogate-escaped bytes for the output encoder. */
export function probeJsonString(text: string): string {
  let output = '"', start = 0, offset = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (code >= 0xdc80 && code <= 0xdcff) {
      output += JSON.stringify(text.slice(start, offset)).slice(1, -1) + character;
      start = offset + 1;
    }
    offset += character.length;
  }
  return output + JSON.stringify(text.slice(start)).slice(1, -1) + '"';
}

export function stringValidationOption(key: string, value: string): boolean {
  if (key === "sv" || key === "string_validation") {
    if (!["fail", "replace", "ignore"].includes(value)) throw new Error(`Invalid string validation mode ${value}`);
    return true;
  }
  return key === "svr" || key === "string_validation_replacement";
}

type Text = string | (() => Iterable<string> | AsyncIterable<string>);
export class StringValidation {
  readonly mode: string;
  readonly requested: boolean;
  readonly replacement: string;
  private readonly xml: boolean;
  failed = false;
  constructor(writer: string, private readonly budget?: MediaBudgetTracker) {
    const { format, settings } = parseWriterOptions(writer);
    this.xml = format === "xml";
    for (const [key, value] of settings) stringValidationOption(key, value);
    this.requested = settings.has("string_validation") || settings.has("string_validation_replacement");
    this.mode = settings.get("string_validation") ?? "replace";
    this.replacement = settings.get("string_validation_replacement") ?? "�";
  }
  private invalid(code: number): boolean {
    return code >= 0xdc80 && code <= 0xdcff || this.xml && (
      code < 32 && code !== 9 && code !== 10 && code !== 13 ||
      code === 0xfffe || code === 0xffff);
  }
  async accepts(...values: Text[]): Promise<boolean> {
    if (this.mode !== "fail") return true;
    for (const value of values) for await (const part of this.text(value)) {
      for (const character of part) {
        const code = character.codePointAt(0)!;
        if (this.invalid(code)) { this.failed = true; return false; }
      }
    }
    return true;
  }
  replace(text: string): string {
    if (this.mode !== "replace") return text;
    let output = "";
    for (const character of text) {
      const code = character.codePointAt(0)!;
      output += this.invalid(code) ? this.replacement : character;
    }
    return output;
  }
  /** Keep each owned slice charged while the downstream writer consumes it. */
  private *chunks(text: string, start = 0, end = text.length): Generator<string> {
    for (let offset = start; offset < end; offset += 1024) {
      this.budget?.checkCpu();
      const stop = Math.min(end, offset + 1024), bytes = (stop - offset) * 2;
      try {
        this.budget?.allocateMemory(bytes);
        yield text.slice(offset, stop);
      } finally { this.budget?.releaseMemory(bytes); }
    }
  }
  async *text(value: Text): AsyncGenerator<string> {
    const source = typeof value === "string" ? [value] : value();
    const iterator = Symbol.asyncIterator in source ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();
    let ended = false, failed = false, steps = 0;
    try {
      for (;;) {
        this.budget?.checkCpu();
        const next = await iterator.next();
        this.budget?.checkCpu();
        if (next.done) { ended = true; break; }
        const text = next.value;
        let start = 0, offset = 0;
        if (this.mode === "replace") for (const character of text) {
          const code = character.codePointAt(0)!;
          if (this.invalid(code)) {
            yield* this.chunks(text, start, offset);
            for (const part of this.chunks(this.replacement)) {
              yield part;
              if (++steps % 256 === 0) await yieldTurn();
            }
            start = offset + 1;
          }
          offset += character.length;
          if (offset % 4096 === 0) { this.budget?.checkCpu(); await yieldTurn(); }
        }
        yield* this.chunks(text, start);
      }
    } catch (error) { failed = true; throw error; }
    finally {
      if (!ended) {
        if (failed) { try { await iterator.return?.(); } catch { /* Preserve the read failure. */ } }
        else await iterator.return?.();
      }
    }
  }
}
