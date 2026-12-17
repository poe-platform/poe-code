import { SsconvertError, isSsconvertError } from "../contracts.js";

/** Format packages may retain a different installed engine version. */
export function isCodecWriteFailure(value: unknown): value is CodecWriteFailure {
  return isSsconvertError(value) && value.code === "io" && "bytes" in value && value.bytes instanceof Uint8Array;
}

/** A native writer can publish bytes and still report an export failure. */
export class CodecWriteFailure extends SsconvertError {
  constructor(readonly bytes: Uint8Array, message: string) {
    super("io", message);
  }
}

export class TextConverterUnavailable extends Error {}
