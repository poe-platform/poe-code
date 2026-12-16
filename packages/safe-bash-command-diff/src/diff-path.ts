import { BytePath } from "@poe-code/safe-fs/contracts";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";

export function diffName(bytes: Uint8Array): string | BytePath {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return new BytePath(bytes); }
}

export function childPath(directory: string | BytePath, name: string | BytePath): string | BytePath {
  if (typeof directory === "string" && typeof name === "string") {
    let end = directory.length;
    while (end > 0 && directory[end - 1] === "/") end--;
    return `${directory.slice(0, end)}/${name}`;
  }
  const parent = typeof directory === "string" ? encodeBytes(directory) : directory.bytes();
  const child = typeof name === "string" ? encodeBytes(name) : name.bytes();
  let end = parent.length;
  while (end > 0 && parent[end - 1] === 47) end--;
  const bytes = new Uint8Array(end + 1 + child.length);
  bytes.set(parent.subarray(0, end)); bytes[end] = 47; bytes.set(child, end + 1);
  return new BytePath(bytes);
}

export function splitDiffPath(path: string | BytePath): [string | BytePath, string | BytePath] {
  const bytes = typeof path === "string" ? encodeBytes(path) : path.bytes();
  let end = bytes.length;
  while (end > 1 && bytes[end - 1] === 47) end--;
  const slash = bytes.subarray(0, end).lastIndexOf(47);
  return [diffName(slash > 0 ? bytes.subarray(0, slash) : Uint8Array.of(47)), diffName(bytes.subarray(slash + 1, end))];
}

/** Encode message text as UTF-8 while retaining raw path bytes in diagnostics. */
export function diffMessage(parts: TemplateStringsArray, ...values: (string | BytePath)[]): Uint8Array {
  const chunks = parts.flatMap((part, index) => [encodeBytes(part), ...(index < values.length
    ? [typeof values[index] === "string" ? encodeBytes(values[index]) : values[index]!.bytes()] : [])]);
  const result = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
