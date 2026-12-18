import type { ResourceReadResult } from "./catalog.js";

/** Measure validated MCP content before making decoded or serialized copies. */
export function resourceBytes(contents: ResourceReadResult["contents"], admit: (size: number) => void): number {
  let size = 0;
  const add = (bytes: number) => { size += bytes; admit(size); };
  const text = (value: string, quoted: boolean) => {
    if (quoted) add(2);
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index), next = value.charCodeAt(index + 1);
      const pair = code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
      if (quoted && (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13)) add(2);
      else if (quoted && (code < 32 || code >= 0xd800 && code <= 0xdfff && !pair)) add(6);
      else if (code < 128) add(1);
      else if (code < 2048) add(2);
      else if (pair) { add(4); index++; }
      else add(3);
    }
  };
  const json = (value: unknown): void => {
    if (typeof value === "string") { text(value, true); return; }
    if (value === null || typeof value !== "object") { add((JSON.stringify(value) ?? "null").length); return; }
    add(2);
    let count = 0;
    if (Array.isArray(value)) {
      for (const item of value) { if (count++) add(1); json(item); }
    } else {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const item = (value as Record<string, unknown>)[key];
        if (item === undefined) continue;
        if (count++) add(1);
        text(key, true); add(1); json(item);
      }
    }
  };
  if (contents.length === 1) {
    const content = contents[0];
    if ("text" in content) text(content.text, false);
    // The MCP client validates canonical, padded base64 before returning it.
    else add(content.blob.length / 4 * 3 - (content.blob.endsWith("==") ? 2 : content.blob.endsWith("=") ? 1 : 0));
  } else json(contents);
  return size;
}
