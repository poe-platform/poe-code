import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { readFuseFileStream } from "@poe-platform/safe-fs/runtime-core";

export async function* readJsonLines(
  fs: FuseFileSystem,
  filePath: string
): AsyncGenerator<unknown> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const pending: string[] = [];
  for await (const bytes of readFuseFileStream(fs, filePath)) {
    const chunk = decoder.decode(bytes, { stream: true });
    const end = chunk.lastIndexOf("\n");
    if (end === -1) {
      pending.push(chunk);
      continue;
    }
    pending.push(chunk.slice(0, end));
    const complete = pending.join("");
    pending.length = 0;
    yield* parseJsonLines(complete);
    pending.push(chunk.slice(end + 1));
  }
  pending.push(decoder.decode());
  yield* parseJsonLines(pending.join(""));
}

export function* parseJsonLines(content: string): Generator<unknown> {
  let start = 0;
  while (start < content.length) {
    const end = content.indexOf("\n", start);
    const rawLine = end === -1 ? content.slice(start) : content.slice(start, end);
    start = end === -1 ? content.length : end + 1;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim().length === 0) {
      continue;
    }
    try {
      yield JSON.parse(line) as unknown;
    } catch {
      // Agent trace files may contain partially written lines; keep scanning.
    }
  }
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

export function parseDate(value: unknown): Date | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const milliseconds = value > 10_000_000_000 ? value : value * 1_000;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function newestDate(first: Date | undefined, second: Date | undefined): Date | undefined {
  if (!first) return second;
  if (!second) return first;
  return first.getTime() >= second.getTime() ? first : second;
}
