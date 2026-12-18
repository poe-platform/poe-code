import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { codeOf } from "safe-bash-io-engine/internal";

/** One bounded virtual database read per kind, shared by predicates and output. */
export class FindAccounts {
  private readonly databases = new Map<string, { names: Map<string, number>; ids: Map<number, string> }>();
  private readonly failures = new Map<string, unknown>();
  private readonly releases: (() => void)[] = [];
  private totalBytes = 0;
  constructor(private readonly context: CommandContext) {}

  async load(path: "/etc/passwd" | "/etc/group"): Promise<{ names: Map<string, number>; ids: Map<number, string> }> {
    if (this.failures.has(path)) throw this.failures.get(path);
    const cached = this.databases.get(path);
    if (cached) return cached;
    const context = this.context;
    context.signal.throwIfAborted();
    context.checkBudget?.();
    // Cover the stream's byte buffers before requesting input.
    const release = context.memoryBudget?.reserve(4096);
    try {
      const names = new Map<string, number>();
      const ids = new Map<number, string>();
      const decoder = new TextDecoder();
      let line = "";
      const record = () => {
        const fields = line.split(":", 4);
        const name = fields[0], digits = fields[2];
        if (name && !name.startsWith("#") && digits && (path === "/etc/group" || fields.length === 4)) {
          let id = 0;
          for (const digit of digits) {
            if (digit < "0" || digit > "9") { id = NaN; break; }
            id = id * 10 + digit.charCodeAt(0) - 48;
            if (!Number.isSafeInteger(id)) break;
          }
          if (Number.isSafeInteger(id)) {
            if (!ids.has(id)) ids.set(id, name);
            if (!names.has(name)) names.set(name, id);
          }
        }
        line = "";
      };
      const maxBytes = Math.max(0, Math.min(1_048_576, (context.inputBudget?.maxBytes ?? Infinity) - this.totalBytes));
      try {
        for await (const bytes of readFuseFileStream(context.fs, path, { signal: context.signal, chunkSize: 1024, maxBytes })) {
          context.signal.throwIfAborted();
          context.checkBudget?.();
          this.totalBytes += bytes.length;
          context.inputBudget?.check(this.totalBytes);
          // Retain admission for decoded lines, split scratch and both indexes.
          const retained = context.memoryBudget?.reserve(256 + bytes.length * 32);
          if (retained) this.releases.push(retained);
          const text = decoder.decode(bytes, { stream: true });
          for (const character of text) {
            if (character === "\n") record();
            else line += character;
          }
          await yieldTurn(context.signal);
        }
        line += decoder.decode();
        if (line) record();
      } catch (error) {
        context.signal.throwIfAborted();
        if (codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR") throw error;
      }
      context.signal.throwIfAborted();
      context.checkBudget?.();
      const database = { names, ids };
      this.databases.set(path, database);
      return database;
    } catch (error) {
      this.failures.set(path, error);
      throw error;
    } finally { release?.(); }
  }

  [Symbol.dispose](): void {
    this.databases.clear();
    this.failures.clear();
    while (this.releases.length) this.releases.pop()!();
  }
}
