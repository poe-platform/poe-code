import {
  ZStream,
  Z_OK,
  Z_STREAM_END,
  Z_BUF_ERROR,
  Z_DATA_ERROR,
  Z_NO_FLUSH,
  Z_FINISH,
  zlibDeflateInit2,
  zlibDeflate,
  zlibDeflateEnd
} from "pako";
import {RustInflater} from "safe-bash-byte-codec-engine";
import { CodecError, defaultRuntime, type CodecRuntime, type ByteSource } from "./runtime.js";

export interface CodecInput {
  chunk(): Promise<Uint8Array | undefined>;
  restore(bytes: Uint8Array): void;
}

export interface CodecOptions {
  readonly mode: "gzip" | "gunzip" | "inflate-raw" | "deflate-raw" | "inflate-zlib" | "deflate-zlib";
  readonly chunkSize?: number;
  readonly level?: number;
  readonly onFailure?: (error: unknown) => void;
  /** Admission before decoding each gzip member, including the first. */
  readonly onMember?: () => void;
  /** Node archive streams stop at zero padding; Python text openers resume members. */
  readonly padding?: "terminal" | "members";
  /** Require EOF immediately after the first gzip member, including no padding. */
  readonly singleMember?: boolean;
}
export interface CompressionReader extends CodecInput {
  close(): Promise<void>;
}
export interface CompressionCodec {
  readonly memberAdmission: true;
  CodecReader: new (source: ByteSource, signal: AbortSignal) => CompressionReader;
  codec(input: CodecInput, options: CodecOptions, signal: AbortSignal): ByteSource;
}

export function createCompressionCodec(runtime: CodecRuntime = defaultRuntime): CompressionCodec {
  const { yieldTurn, readBytes, diagnostic } = runtime;
  class CodecReader implements CodecInput {
    private readonly iterator: AsyncGenerator<Uint8Array>;
    private pending: Uint8Array = new Uint8Array();
    private pulls = 0;
    private closing: Promise<void> | undefined;
    constructor(
      source: ByteSource,
      private readonly signal: AbortSignal
    ) {
      this.iterator = readBytes(source, signal);
    }
    async chunk(): Promise<Uint8Array | undefined> {
      this.signal.throwIfAborted();
      if (this.closing) return undefined;
      if (this.pending.length) {
        const bytes = this.pending;
        this.pending = new Uint8Array();
        return bytes;
      }
      for (;;) {
        if (++this.pulls % 64 === 0) await yieldTurn(this.signal);
        const next = await this.iterator.next();
        this.signal.throwIfAborted();
        if (this.closing || next.done) return undefined;
        if (next.value.length) return next.value;
      }
    }
    restore(bytes: Uint8Array): void {
      this.pending = bytes;
    }
    close(): Promise<void> {
      this.pending = new Uint8Array();
      return (this.closing ??= this.iterator.return(undefined).then(() => {}));
    }
  }

  function codecError(status: number, message: string): unknown {
    const error = new Error(message || "internal error");
    Object.assign(error, {
      code:
        status === Z_BUF_ERROR
          ? "Z_BUF_ERROR"
          : status === Z_DATA_ERROR
            ? "Z_DATA_ERROR"
            : "Z_STREAM_ERROR"
    });
    return diagnostic(error);
  }

  async function* codec(input: CodecInput, options: CodecOptions, signal: AbortSignal): ByteSource {
    signal.throwIfAborted();
    const requestedSize = options.chunkSize ?? 64 * 1024;
    if (!Number.isSafeInteger(requestedSize) || requestedSize <= 0)
      throw new RangeError("invalid codec chunk size");
    const chunkSize = Math.min(requestedSize, 64 * 1024);
    let output = new Uint8Array(chunkSize);
    const encoding = options.mode === "gzip" || options.mode === "deflate-raw" || options.mode === "deflate-zlib";
    const stream = new ZStream();
    const inflater = encoding ? undefined : new RustInflater(options.mode === "inflate-raw" ? -15 : options.mode === "inflate-zlib" ? 15 : 31);
    const initialized = encoding
      ? zlibDeflateInit2(
          stream,
          options.level ?? 6,
          8,
          options.mode === "deflate-raw" ? -15 : options.mode === "deflate-zlib" ? 15 : 31,
          8,
          0,
          true
        )
      : Z_OK;
    if (initialized !== Z_OK) {
      if (encoding) zlibDeflateEnd(stream);
      else inflater!.close();
      throw codecError(initialized, stream.msg);
    }
    let current: Uint8Array = new Uint8Array();
    let offset = 0;
    let eof = false;
    let needsInput = true;
    let memberEnded = false;
    let calls = 0;
    let work = 0;
    let filled = 0;
    try {
      if (options.mode === "gunzip") options.onMember?.();
      for (;;) {
        signal.throwIfAborted();
        if (needsInput || memberEnded) {
          if (offset === current.length && !eof) {
            let ready = false;
            const pending = input.chunk().then(
              (value) => {
                ready = true;
                return value;
              },
              (error) => {
                options.onFailure?.(error);
                throw error;
              }
            );
            if (filled) {
              const turn = new AbortController();
              try {
                await Promise.race([pending, yieldTurn(AbortSignal.any([signal, turn.signal]))]);
              } finally {
                turn.abort();
              }
              if (!ready) {
                yield output.subarray(0, filled);
                output = new Uint8Array(chunkSize);
                filled = 0;
                signal.throwIfAborted();
              }
            }
            current = (await pending) ?? new Uint8Array();
            offset = 0;
            eof = current.length === 0;
          }
          if (memberEnded) {
            if (eof) return;
            if (options.singleMember) throw codecError(Z_DATA_ERROR, "trailing data after gzip member");
            if (current[offset] === 0 && options.padding !== "members") {
              while ((await input.chunk()) !== undefined) await yieldTurn(signal);
              return;
            }
            // Gzip permits zero padding between members and at EOF. Padding
            // never licenses discarding subsequent members or corrupt data.
            while (current[offset] === 0) {
              signal.throwIfAborted();
              offset++;
              if (++work >= 64 * 1024) { await yieldTurn(signal); work = 0; }
              if (offset === current.length) {
                current = (await input.chunk()) ?? new Uint8Array();
                offset = 0;
                if (!current.length) return;
              }
            }
            options.onMember?.();
            inflater!.reset();
            memberEnded = false;
          }
          stream.input = current;
          stream.next_in = offset;
          stream.avail_in = Math.min(current.length - offset, 64 * 1024);
        }
        stream.output = output;
        stream.next_out = filled;
        stream.avail_out = chunkSize - filled;
        const before = stream.avail_in;
        let status: number;
        if (encoding) status = zlibDeflate(stream, eof ? Z_FINISH : Z_NO_FLUSH);
        else {
          const step = inflater!.push(current.subarray(offset, offset + stream.avail_in), output.subarray(filled));
          stream.next_in = offset + step.read;
          stream.avail_in -= step.read;
          stream.next_out = filled + step.written;
          stream.avail_out -= step.written;
          stream.msg = step.message;
          status = step.status;
        }
        offset = stream.next_in;
        const consumed = before - stream.avail_in;
        const produced = stream.next_out - filled;
        filled = stream.next_out;
        if (status !== Z_OK && status !== Z_STREAM_END && status !== Z_BUF_ERROR) {
          // Python gzip text streams return the decoded member before reporting its bad trailer.
          if (filled && options.mode === "gunzip" && options.padding === "members" && status === Z_DATA_ERROR
              && (stream.msg === "incorrect data check" || stream.msg === "incorrect length check")) {
            yield output.subarray(0, filled);
          }
          throw codecError(status, stream.msg);
        }
        if (filled === chunkSize || (status === Z_STREAM_END && filled)) {
          yield output.subarray(0, filled);
          output = new Uint8Array(chunkSize);
          filled = 0;
        }
        signal.throwIfAborted();
        work += consumed + produced;
        if (++calls >= 64 || work >= 64 * 1024) {
          await yieldTurn(signal);
          calls = 0;
          work = 0;
        }
        if (status === Z_STREAM_END) {
          if (options.mode === "inflate-raw" || options.mode === "inflate-zlib") {
            input.restore(current.subarray(offset));
            return;
          }
          if (encoding) return;
          memberEnded = true;
        }
        if (!consumed && !produced && status !== Z_STREAM_END) {
          if (eof) {
            // Preserve decoded bytes even when the stream never reaches its end marker.
            if (filled) yield output.subarray(0, filled);
            throw diagnostic(new CodecError("unexpected end of file"));
          }
          if (stream.avail_in) throw codecError(status, stream.msg);
        }
        needsInput = stream.avail_in === 0 && stream.avail_out !== 0;
      }
    } catch (error) {
      options.onFailure?.(error);
      throw error;
    } finally {
      if (encoding) zlibDeflateEnd(stream);
      else inflater!.close();
      stream.input = new Uint8Array();
      stream.output = new Uint8Array();
    }
  }

  return { codec, CodecReader, memberAdmission: true };
}

export { CodecError, defaultRuntime, yieldEventLoop, type ByteSource, type CodecRuntime } from "./runtime.js";
export { createByteCodec, transformBytes, ByteCodecError, type ByteCodec, type ByteCodecOptions } from "./bytes.js";
