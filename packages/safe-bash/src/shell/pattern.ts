import { latin1Text } from "../byte-encoding.js";
import { shellValueBytes } from "../contracts/value.js";
import { scanString, stringCheckpoint, type StringWork } from "./string-operations.js";

export * from "safe-bash-io-engine/shell/pattern";

export async function hasGlobPattern(pattern: string, extglob: boolean, work: StringWork): Promise<boolean> {
  if (!pattern.includes("[")) return /(?:^|[^\\])(?:\\\\)*[*?]/u.test(pattern)
    || extglob && /(?:^|[^\\])(?:\\\\)*[+@!]\(/u.test(pattern);
  let bracket = false;
  for (let index = 0; index < pattern.length; index++) {
    const pending = stringCheckpoint(work);
    if (pending) await pending;
    const character = pattern[index]!;
    if (character === "\\") {
      if (pattern[index + 1] === "/") bracket = false;
      index++;
    } else if (character === "*" || character === "?" || extglob && "+@!".includes(character) && pattern[index + 1] === "(") return true;
    else if (character === "/") bracket = false;
    else if (character === "[") bracket = true;
    // Bash selects globbing even for empty/invalid classes such as []. Only
    // an unclosed bracket is literal; stars and question marks remain active.
    else if (character === "]" && bracket) return true;
  }
  return false;
}

// Matching may use bytes, but filesystem paths and expanded words retain UTF-8.
export async function patternText(value: string, bytes: boolean, work: StringWork): Promise<string> {
  if (!bytes) return value;
  const size = (await scanString(value, work)).bytes;
  if (size === value.length) return value;
  work.allocation?.reserve(size * 2, 0);
  return latin1Text(shellValueBytes(value, work.allocation));
}
