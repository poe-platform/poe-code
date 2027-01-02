import type { SourceLocation } from "./ast.js";
import type { Builtin } from "./builtins.js";
import { resolvePath } from "./files.js";
import type { LoadedSources } from "./sources.js";
import { compare, type ScadValue } from "./values.js";

/** Data imports share source capabilities, caching, byte limits and cancellation. */
export function importBuiltin(readFile: LoadedSources["readFile"], location: () => SourceLocation, step: (cost?: number) => boolean): Builtin {
  return {
    parameters: ["file", "type"],
    *evaluate([file, type], allocate, warn) {
      const filename = typeof file === "string" ? file : "";
      const extension = filename.slice(filename.lastIndexOf("/") + 1).includes(".") ? filename.slice(filename.lastIndexOf(".")).toLowerCase() : "";
      const explicit = typeof type === "string" && type !== "";
      if ((explicit ? type : extension) !== (explicit ? "json" : ".json")) {
        warn(explicit ? `Unsupported file type '${type}' while trying to import '${filename}'`
          : extension ? `Unsupported file extension '${extension}' while trying to import '${filename}'`
            : `No file extension or type while trying to import '${filename}'`);
        return undefined;
      }
      const site = location(), slash = site.file.lastIndexOf("/");
      const path = resolvePath(slash < 0 ? "." : site.file.slice(0, slash) || "/", filename);
      let bytes: Uint8Array | undefined;
      yield readFile(path, site).then(value => { bytes = value; });
      if (!bytes) { warn(`Could not read file '${filename}'`); return undefined; }
      if (step(bytes.byteLength)) yield;
      let input: unknown;
      try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { warn(`Failed to parse file '${filename}': invalid JSON`); return undefined; }
      const result: ScadValue[] = [];
      const pending: { input: unknown; target: ScadValue[] | Map<string, ScadValue>; key: string | number }[] = [{ input, target: result, key: 0 }];
      while (pending.length) {
        if (step()) yield;
        const { input, target, key } = pending.pop()!;
        allocate(1);
        // JSON.parse accepts isolated UTF-16 surrogates and overflowing
        // numbers; native JSON imports reject both instead of exposing them.
        const strings = typeof key === "string" ? [key] : [];
        if (typeof input === "string") strings.push(input);
        for (const value of strings) {
          allocate(value.length);
          for (const character of value) {
            if (step()) yield;
            const code = character.codePointAt(0)!;
            if (code >= 0xd800 && code <= 0xdfff) { warn(`Failed to parse file '${filename}': invalid Unicode string`); return undefined; }
          }
        }
        let value: ScadValue;
        if (typeof input === "number") {
          if (!Number.isFinite(input)) { warn(`Failed to parse file '${filename}': number overflow`); return undefined; }
          value = input;
        } else if (typeof input === "string" || typeof input === "boolean") value = input;
        else if (Array.isArray(input)) {
          allocate(input.length);
          value = new Array<ScadValue>(input.length);
          for (let i = input.length - 1; i >= 0; i--) {
            if (step()) yield;
            pending.push({ input: input[i], target: value, key: i });
          }
        } else if (input !== null && typeof input === "object") {
          const keys = Object.keys(input);
          allocate(keys.length);
          keys.sort((a, b) => { step(a.length + b.length + 1); return compare(a, b)!; });
          value = { kind: "object", members: new Map() };
          for (let i = keys.length - 1; i >= 0; i--) {
            if (step()) yield;
            const name = keys[i]!;
            pending.push({ input: (input as Record<string, unknown>)[name], target: value.members, key: name });
          }
        }
        if (target instanceof Map) target.set(key as string, value);
        else target[key as number] = value;
      }
      return result[0];
    }
  };
}
