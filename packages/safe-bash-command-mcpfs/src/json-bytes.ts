export function textBytes(value: string, quoted: boolean, admit: (size: number) => void): number {
  let size = 0;
  const add = (bytes: number) => { size += bytes; admit(size); };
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
  return size;
}

/** Measure validated JSON data, stopping as soon as admission fails. */
export function jsonBytes(value: unknown, admit: (size: number) => void, space = 0): number {
  let size = 0;
  const add = (bytes: number) => { size += bytes; admit(size); };
  const json = (value: unknown, depth = 0): void => {
    if (typeof value === "string") { size += textBytes(value, true, bytes => admit(size + bytes)); return; }
    if (value === null || typeof value !== "object") { add((JSON.stringify(value) ?? "null").length); return; }
    add(2);
    let count = 0;
    if (Array.isArray(value)) {
      for (const item of value) { if (count++) add(1); if (space) add(1 + (depth + 1) * space); json(item, depth + 1); }
    } else {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const item = (value as Record<string, unknown>)[key];
        if (item === undefined) continue;
        if (count++) add(1);
        if (space) add(1 + (depth + 1) * space);
        size += textBytes(key, true, bytes => admit(size + bytes)); add(space ? 2 : 1); json(item, depth + 1);
      }
    }
    if (space && count) add(1 + depth * space);
  };
  json(value);
  return size;
}
