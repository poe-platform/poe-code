import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

/** Resolve external file references without buffering the relationship target. */
export async function resolveDocxLink(storage: PagedStorage, target: SofficeSnapshot, inputPath: string, signal: AbortSignal): Promise<SofficeSnapshot> {
  const head = await storage.read(target.position, Math.min(2, target.size));
  if (!target.size || head[0] === 35) return target;
  // A URI scheme is ASCII and ends before the first path/query/fragment delimiter.
  scheme: for (let at = 0; at < target.size; at += 16384) {
    signal.throwIfAborted();
    await yieldTurn(signal);
    const bytes = await storage.read(target.position + at, Math.min(16384, target.size - at));
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index]!, first = at + index === 0;
      if (byte === 58 && !first) return target;
      if (!(byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || !first && (byte >= 48 && byte <= 57 || byte === 43 || byte === 45 || byte === 46))) break scheme;
    }
  }
  const encoder = new TextEncoder(), segments = new RetainedSpans(storage, signal);
  const network = head[0] === 47 && head[1] === 47;
  const start = network ? 2 : head[0] === 47 ? 1 : 0;
  if (!start) {
    const directory = inputPath.slice(1, inputPath.lastIndexOf("/") + 1);
    for (const part of directory.split("/").slice(0, -1)) {
      const bytes = encoder.encode(`${encodeURIComponent(part)}/`);
      await segments.add({position: await storage.append(bytes), size: bytes.length});
    }
  }
  let segment = start, pathEnd = target.size;
  const add = async (end: number, slash: boolean) => {
    const size = end - segment;
    const dots = size <= 6 ? new TextDecoder().decode(await storage.read(target.position + segment, size)).replaceAll("%2e", ".").replaceAll("%2E", ".") : "";
    if (dots === "..") segments.count = Math.max(network ? 1 : 0, segments.count - 1);
    else if (dots !== "." && (size || slash)) await segments.add({position: target.position + segment, size: size + Number(slash)});
    segment = end + 1;
  };
  path: for (let at = start; at < target.size; at += 16384) {
    signal.throwIfAborted();
    await yieldTurn(signal);
    const bytes = new Uint8Array(await storage.read(target.position + at, Math.min(16384, target.size - at)));
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index]!;
      if (byte === 63 || byte === 35) {pathEnd = at + index; break path;}
      if (byte === 47) await add(at + index, true);
    }
  }
  await add(pathEnd, false);
  const path = await segments.finish(), position = storage.allocate(0);
  let size = 0;
  const prefix = encoder.encode(network ? "file://" : "file:///");
  await storage.append(prefix); size += prefix.length;
  for (let at = 0; at < path.size; at += 4096) {
    signal.throwIfAborted();
    let encoded = "";
    for (const byte of await storage.read(path.position + at, Math.min(4096, path.size - at))) {
      const char = String.fromCharCode(byte);
      encoded += byte <= 32 || byte >= 127 || '"<>`{}\\'.includes(char) ? `%${byte.toString(16).toUpperCase().padStart(2, "0")}` : char;
    }
    const bytes = encoder.encode(encoded);
    await storage.append(bytes); size += bytes.length;
  }
  for (let at = pathEnd; at < target.size; at += 16384) {
    signal.throwIfAborted();
    const bytes = new Uint8Array(await storage.read(target.position + at, Math.min(16384, target.size - at)));
    await storage.append(bytes); size += bytes.length;
  }
  return {position, size};
}

/** Resolve a buffered external relationship with the retained resolver's URI rules. */
export function resolveDocxLinkSync(target: string, inputPath: string): string {
  if (!target || target[0] === "#") return target;
  for (let at = 0; at < target.length; at++) {
    const byte = target.charCodeAt(at), first = at === 0;
    if (byte === 58 && !first) return target;
    if (!(byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || !first && (byte >= 48 && byte <= 57 || byte === 43 || byte === 45 || byte === 46))) break;
  }
  const network = target.startsWith("//"), start = network ? 2 : target.startsWith("/") ? 1 : 0;
  const segments = start ? [] : inputPath.slice(1, inputPath.lastIndexOf("/") + 1).split("/").slice(0, -1).map(part => `${encodeURIComponent(part)}/`);
  let end = start;
  while (end < target.length && target[end] !== "?" && target[end] !== "#") end++;
  const parts = target.slice(start, end).split("/");
  for (const [index, part] of parts.entries()) {
    const dots = part.replaceAll("%2e", ".").replaceAll("%2E", "."), slash = index < parts.length - 1;
    if (dots === "..") segments.length = Math.max(network ? 1 : 0, segments.length - 1);
    else if (dots !== "." && (part.length || slash)) segments.push(part + (slash ? "/" : ""));
  }
  let path = network ? "file://" : "file:///";
  for (const byte of new TextEncoder().encode(segments.join(""))) {
    const char = String.fromCharCode(byte);
    path += byte <= 32 || byte >= 127 || '"<>`{}\\'.includes(char) ? `%${byte.toString(16).toUpperCase().padStart(2, "0")}` : char;
  }
  return path + target.slice(end);
}
