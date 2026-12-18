import { latin1Text } from "../byte-encoding.js";
import { shellValueBytes } from "../contracts/value.js";
import { scanString, type StringWork } from "./string-operations.js";

export * from "safe-bash-io-engine/shell/pattern";

// Matching may use bytes, but filesystem paths and expanded words retain UTF-8.
export async function patternText(value: string, bytes: boolean, work: StringWork): Promise<string> {
  if (!bytes) return value;
  const size = (await scanString(value, work)).bytes;
  if (size === value.length) return value;
  work.allocation?.reserve(size * 2, 0);
  return latin1Text(shellValueBytes(value, work.allocation));
}
