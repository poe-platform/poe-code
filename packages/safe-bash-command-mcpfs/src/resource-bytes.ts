import type { ResourceReadResult } from "./catalog.js";
import { jsonBytes, textBytes } from "./json-bytes.js";

/** Measure validated MCP content before making decoded or serialized copies. */
export function resourceBytes(contents: ResourceReadResult["contents"], admit: (size: number) => void): number {
  if (contents.length !== 1) return jsonBytes(contents, admit);
  const content = contents[0];
  if ("text" in content) return textBytes(content.text, false, admit);
  // The MCP client validates canonical, padded base64 before returning it.
  const size = content.blob.length / 4 * 3 - (content.blob.endsWith("==") ? 2 : content.blob.endsWith("=") ? 1 : 0);
  admit(size);
  return size;
}
