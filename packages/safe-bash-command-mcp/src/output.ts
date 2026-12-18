import type { CommandContext, OutputOperation } from "safe-bash-contracts";

export type CommandOutput = string | { json: unknown; space?: number } | { module: unknown };
export class CommandOutputLimitError extends Error {}

// Count UTF-8 after zero, one or two JSON quoting passes, without making the copies.
function textBytes(text: string, quotes: number, admit: (bytes: number) => void, checkBudget?: () => void): void {
  if (quotes > 0) admit(quotes === 1 ? 2 : 6);
  for (let index = 0; index < text.length; index++) {
    if (index % 1024 <= 1) checkBudget?.();
    const code = text.charCodeAt(index);
    const next = text.charCodeAt(index + 1);
    const pair = code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
    if (quotes && (code === 34 || code === 92)) admit(quotes === 1 ? 2 : 4);
    else if (quotes && (code === 8 || code === 9 || code === 10 || code === 12 || code === 13)) admit(quotes === 1 ? 2 : 3);
    else if (quotes && (code < 32 || (code >= 0xd800 && code <= 0xdfff && !pair))) admit(quotes === 1 ? 6 : 7);
    else if (code < 128) admit(1);
    else if (code < 2048) admit(2);
    else if (pair) { admit(4); index++; }
    else admit(3);
  }
}

interface Fragment { text: string; quotes: number; nested?: boolean }

function* fragments(value: CommandOutput, signal?: AbortSignal, memoryBudget?: CommandContext["memoryBudget"], checkBudget?: () => void): Generator<Fragment> {
  const ancestors = new Set<object>();
  const normalize = (item: unknown, key: string): unknown => {
    if (item !== null && typeof item === "object" && "toJSON" in item && typeof item.toJSON === "function") item = item.toJSON(key);
    if (item instanceof Number || item instanceof String || item instanceof Boolean) item = item.valueOf();
    return item;
  };
  function* json(item: unknown, space: number, nested: boolean, key = "", depth = 0, prepared = false): Generator<Fragment> {
    signal?.throwIfAborted();
    checkBudget?.();
    const release = memoryBudget?.reserve(128);
    try {
      if (!prepared) item = normalize(item, key);
      if (typeof item === "string") { yield { text: item, quotes: 1, nested }; return; }
      if (item === null || typeof item !== "object") {
        yield { text: JSON.stringify(item) ?? "null", quotes: 0, nested };
        return;
      }
      if (ancestors.has(item)) throw new TypeError("Converting circular structure to JSON");
      ancestors.add(item);
      try {
        const array = Array.isArray(item);
        yield { text: array ? "[" : "{", quotes: 0, nested };
        let count = 0;
        function* entry(child: unknown, name: string): Generator<Fragment> {
          checkBudget?.();
          child = normalize(child, name);
          if (!array && (child === undefined || typeof child === "function" || typeof child === "symbol")) return;
          if (count++) yield { text: ",", quotes: 0, nested };
          if (space) yield { text: "\n" + " ".repeat((depth + 1) * space), quotes: 0, nested };
          if (!array) {
            yield { text: name, quotes: 1, nested };
            yield { text: space ? ": " : ":", quotes: 0, nested };
          }
          yield* json(child, space, nested, name, depth + 1, true);
        }
        if (Array.isArray(item)) {
          for (let index = 0; index < item.length; index++) yield* entry(item[index], String(index));
        } else {
          for (const name in item) {
            if (!Object.hasOwn(item, name)) continue;
            const child = (item as Record<string, unknown>)[name];
            yield* entry(child, name);
          }
        }
        if (space && count) yield { text: "\n" + " ".repeat(depth * space), quotes: 0, nested };
        yield { text: array ? "]" : "}", quotes: 0, nested };
      } finally { ancestors.delete(item); }
    } finally { release?.(); }
  }
  if (typeof value === "string") yield { text: value, quotes: 0 };
  else if ("json" in value) {
    yield* json(value.json, value.space ?? 0, false);
    yield { text: "\n", quotes: 0 };
  } else {
    yield { text: '// Generated remote MCP schema artifact. Credentials are resolved by the host.\nexport default JSON.parse("', quotes: 0 };
    yield* json(value.module, 0, true);
    yield { text: '");\n', quotes: 0 };
  }
}

/** Preflight artifact formats without allocating their serialized strings. */
export function outputBytes(value: CommandOutput, maxBytes: number): number {
  let bytes = 0;
  for (const fragment of fragments(value)) {
    if (fragment.nested) bytes -= 2;
    textBytes(fragment.text, fragment.quotes + (fragment.nested ? 1 : 0), size => {
      bytes += size;
      if (bytes > maxBytes) throw new CommandOutputLimitError("MCP command output byte limit exceeded");
    });
  }
  return bytes;
}

/** Admit every retained fragment before serialization, then publish only complete output. */
export async function emit(operation: OutputOperation, value: CommandOutput, maxBytes: number,
  memoryBudget?: CommandContext["memoryBudget"], checkBudget?: () => void): Promise<number> {
  checkBudget?.();
  let bytes = 0;
  const releases: (() => void)[] = [];
  const parts: string[] = [];
  try {
    for (const fragment of fragments(value, operation.signal, memoryBudget, checkBudget)) {
      checkBudget?.();
      const before = bytes;
      if (fragment.nested) bytes -= 2;
      textBytes(fragment.text, fragment.quotes + (fragment.nested ? 1 : 0), size => {
        operation.signal.throwIfAborted();
        bytes += size;
        if (bytes > maxBytes) throw new CommandOutputLimitError("MCP command output byte limit exceeded");
      }, checkBudget);
      // Intermediate quoting strings, retained UTF-16, encoding scratch and bookkeeping.
      const release = memoryBudget?.reserve((bytes - before + 2) * 6 + 128);
      if (release !== undefined) releases.push(release);
      let text = fragment.text;
      for (let pass = 0; pass < fragment.quotes + (fragment.nested ? 1 : 0); pass++) text = JSON.stringify(text);
      parts.push(fragment.nested ? text.slice(1, -1) : text);
    }
    const encoder = new TextEncoder();
    let buffer = new Uint8Array(Math.min(bytes, 16 * 1024)), offset = 0, remaining = bytes;
    for (const part of parts) {
      let start = 0;
      while (start < part.length) {
        operation.signal.throwIfAborted();
        checkBudget?.();
        const { read, written } = encoder.encodeInto(part.slice(start), buffer.subarray(offset));
        start += read;
        offset += written;
        if (offset === buffer.length || start < part.length) {
          await operation.output.write(buffer.subarray(0, offset));
          remaining -= offset;
          buffer = new Uint8Array(Math.min(remaining, 16 * 1024));
          offset = 0;
        }
      }
    }
    if (offset) { checkBudget?.(); operation.signal.throwIfAborted(); await operation.output.write(buffer.subarray(0, offset)); }
    return bytes;
  } finally {
    try { if (operation.signal.aborted) await operation.close(); }
    finally { for (const release of releases) release(); }
  }
}
