import type { CommandContext } from "safe-bash-contracts/command";
import { readBytes, writeBytes } from "safe-bash-contracts/io";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { PdftkArguments } from "./arguments.js";

export class PdftkInteractionError extends Error {}

export function* askPdftk(message: string): Generator<string, string, string | undefined> {
  const answer = yield message;
  if (answer === undefined) throw new PdftkInteractionError("Error: End of input while waiting for an answer.\n");
  return answer;
}

export function* confirmPdftkOverwrite(path: string): Generator<string, void, string | undefined> {
  const answer = yield* askPdftk(`Overwrite existing file '${path}'? (y/n) `);
  if (answer.toLowerCase() !== "y" && answer.toLowerCase() !== "yes") {
    throw new PdftkInteractionError(`Error: Output file '${path}' was not overwritten.\n`);
  }
}

export function pdftkProgress(options: PdftkArguments): string {
  return `pdftk: ${options.operation}\n${options.inputs.map(input => `Input PDF: ${input.file}\n`).join("")}Output: ${options.outputTarget ?? "-"}\n`;
}

export async function drainPdftkSteps<T>(steps: Generator<void | string, T, string | undefined>, prompt: (message: string) => string | undefined | Promise<string | undefined>, signal?: AbortSignal): Promise<T> {
  try {
    let next = steps.next();
    while (!next.done) {
      try {
        signal?.throwIfAborted();
        const answer = typeof next.value === "string" ? await prompt(next.value) : (await yieldTurn(signal), undefined);
        next = steps.next(answer);
      } catch (error) { next = steps.throw(error); }
    }
    return next.value;
  } finally { steps.return(undefined as T); }
}

// One cursor serves answers and PDF/data stdin, retaining bytes after a newline.
// Answers are bounded independently of the total command input allowance.
export class PdftkStdin {
  private readonly chunks;
  private chunk: Uint8Array = new Uint8Array(0);
  private offset = 0;
  bytes = 0;

  constructor(private readonly context: CommandContext) {
    this.chunks = readBytes(context.stdin, context.signal);
  }

  async prompt(message: string): Promise<string | undefined> {
    await writeBytes(this.context.stderr, new TextEncoder().encode(message), this.context.signal);
    const release = this.context.memoryBudget?.reserve(4096 * 3);
    try {
      const line = new Uint8Array(4096);
      let length = 0;
      while (true) {
        this.context.signal.throwIfAborted();
        if (this.offset === this.chunk.length) {
          const cursor = this.context.stdinInput;
          const next = cursor
            ? await (cursor.readAvailable?.(4096, this.context.signal) ?? cursor.read(1, this.context.signal))
            : await this.chunks.next();
          if (next.done) {
            this.context.memoryBudget?.reserve(length * 2);
            return length ? new TextDecoder().decode(line.subarray(0, length)) : undefined;
          }
          this.chunk = next.value; this.offset = 0;
          if (!this.chunk.length) continue;
        }
        const byte = this.chunk[this.offset++]!;
        this.context.inputBudget?.check(++this.bytes);
        if (byte === 10) {
          if (line[length - 1] === 13) length--;
          this.context.memoryBudget?.reserve(length * 2);
          return new TextDecoder().decode(line.subarray(0, length));
        }
        if (length === line.length) throw new PdftkInteractionError("Error: Prompt answer exceeds 4096 bytes.\n");
        line[length++] = byte;
        if (length % 64 === 0) await yieldTurn(this.context.signal);
      }
    } finally { release?.(); }
  }

  async *remaining() {
    if (this.offset < this.chunk.length) {
      const rest = this.chunk.subarray(this.offset);
      this.offset = this.chunk.length;
      yield rest;
    }
    yield* this.chunks;
  }

  async close(): Promise<void> {
    this.chunk = new Uint8Array(0); this.offset = 0;
    await this.chunks.return(undefined);
  }
}

export function bufferedPdftkAnswers(stdin = "") {
  let offset = 0;
  return {
    stderr: "",
    prompt(message: string): string | undefined {
      this.stderr += message;
      if (offset === stdin.length) return undefined;
      const end = stdin.indexOf("\n", offset);
      let answer = stdin.slice(offset, end < 0 ? undefined : end);
      offset = end < 0 ? stdin.length : end + 1;
      if (answer.endsWith("\r")) answer = answer.slice(0, -1);
      if (answer.length > 4096 || new TextEncoder().encode(answer).length > 4096) throw new PdftkInteractionError("Error: Prompt answer exceeds 4096 bytes.\n");
      return answer;
    },
  };
}
