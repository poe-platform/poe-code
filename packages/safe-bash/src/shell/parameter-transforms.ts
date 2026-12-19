import { shellValueByteLength, shellValueBytes, shellValueFromBytes, type ShellValue, type ValueAllocation } from "../contracts/value.js";
import { scanString, stringCheckpoint, type StringWork } from "./string-operations.js";
import { decodeEscapeChunk } from "safe-bash-byte-codec-engine/escapes";
import { RustQuoter } from "safe-bash-command-printf/printf-quote";
import { convertCaseCharacter, convertCaseChunk } from "safe-bash-byte-codec-engine/case";
import { isWellFormedString } from "./parameter-trim.js";

interface TransformOptions {
  readonly quoteStyle?: "single" | "double" | "key";
  readonly maximumBytes: number;
  readonly byteLocale: boolean;
  readonly work: StringWork;
  readonly allocation: ValueAllocation;
}

/** Admit output length before materializing transformed values. */
export async function transformParameter(value: ShellValue, operator: "Q" | "E" | "U" | "u" | "L", options: TransformOptions): Promise<ShellValue> {
  const { work, allocation, maximumBytes } = options;
  work.signal.throwIfAborted();
  if (typeof value === "string") {
    if (value.length > maximumBytes) work.exhausted();
    const { bytes } = await scanString(value, work);
    if (bytes > maximumBytes) work.exhausted();
    // Equal UTF-8 and UTF-16 widths prove ASCII, whose uppercase width is fixed.
    // Bound the native conversion; larger values retain the chunked checkpoints.
    if (operator === "U" && bytes === value.length && value.length <= 1024) {
      const pending = stringCheckpoint(work, value.length);
      if (pending) await pending;
      allocation.assertOpen();
      allocation.reserve(value.length * 2 + 64, 1);
      return value.toUpperCase();
    }
    // Keep unchanged scalars in their original representation, after admission.
    if ((operator === "E" || operator === "u") && isWellFormedString(value, false)) {
      const first = value.length ? String.fromCodePoint(value.codePointAt(0)!) : "";
      if (operator === "E" ? !value.includes("\\") && !value.includes("\0")
        : !first || convertCaseCharacter(first, true, !options.byteLocale) === first) {
        allocation.assertOpen();
        return value;
      }
    }
  } else if (shellValueByteLength(value) > maximumBytes) work.exhausted();
  const input = shellValueBytes(value, allocation);
  const quoter = operator === "Q" ? new RustQuoter(!options.byteLocale, options.quoteStyle ?? "single") : undefined;
  try {
    if (quoter) {
      for (let offset = 0; offset < input.length;) {
        const read = quoter.scan(input.subarray(offset));
        const pending = stringCheckpoint(work, read);
        if (pending) await pending;
        offset += read;
      }
    }
    let output: Uint8Array | undefined = undefined;
    let size = 0;
    const scan = async (): Promise<void> => {
      size = 0;
      quoter?.rewind();
      if (!input.length && !quoter) return;
      let offset = 0;
      do {
        const rest = input.subarray(offset);
        const decoded = quoter ? quoter.render(rest)
          : operator === "E" ? decodeEscapeChunk(rest, { unicode: !options.byteLocale, shell: "parameter" })
          : operator === "u" && offset > 0 ? { read: Math.min(rest.length, 1024), bytes: rest.subarray(0, 1024) }
          : convertCaseChunk(rest, operator !== "L", !options.byteLocale, operator === "u");
        const pending = stringCheckpoint(work, decoded.read);
        if (pending) await pending;
        if (size + decoded.bytes.length > maximumBytes) work.exhausted();
        output?.set(decoded.bytes, size);
        size += decoded.bytes.length;
        offset += decoded.read;
        if ("stop" in decoded && decoded.stop) break;
      } while (offset < input.length);
    };
    await scan();
    allocation.reserve(size + 64, 1);
    output = new Uint8Array(size);
    await scan();
    work.signal.throwIfAborted();
    return shellValueFromBytes(output, allocation);
  } finally { quoter?.close(); }
}
