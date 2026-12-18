import { afterEach, expect, it, vi } from "vitest";
import * as json from "safe-bash-docx-engine/argument-json";
import * as creation from "../../src/create-command.js";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

const encoder = new TextEncoder();
afterEach(() => vi.restoreAllMocks());

const commands = [
  ["create", "--content-file"],
  ["template", "apply", "/input.docx", "--data-file"],
  ["batch", "/input.docx", "--ops-file"]
];

async function run(args: string[], source: AsyncIterable<Uint8Array>, options: Parameters<typeof createDocxInspectionCommandEngine>[0], signal = new AbortController().signal) {
  const iterator = source[Symbol.asyncIterator]();
  const returned = vi.spyOn(iterator, "return");
  const stream = { [Symbol.asyncIterator]: () => iterator };
  const opened: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const filesystem = streamingFixture(path => {
    opened.push(path);
    expect(path).toBe("/source.json");
    return stream;
  });
  const result = await createDocxInspectionCommandEngine(options).execute({
    args: [...args, "-o", "/output.docx", "--json"].map(value => encoder.encode(value)),
    cwd: "/", filesystem, signal, stdin: stream,
    stdout: { async write(bytes) { stdout.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new TextDecoder().decode(bytes)); } }
  });
  return { result, opened, returned, stdout: stdout.join(""), stderr: stderr.join("") };
}

for (const path of ["/source.json", "-"]) {
  for (const command of commands) {
    it.each([32, 160])(`bounds ${command.join(" ")} ${path} before parsing (%i-byte chunks)`, async chunkSize => {
      let pulls = 0;
      let closed = 0;
      const parse = vi.spyOn(json, "parseDocxJson");
      const create = vi.spyOn(creation, "executeCreateCommand");
      const source = {
        async *[Symbol.asyncIterator]() {
          try {
            for (let index = 0; index < 5; index++) {
              pulls++;
              yield encoder.encode(" ".repeat(chunkSize));
            }
          } finally {
            await Promise.resolve();
            closed++;
          }
        }
      };
      const output = await run([...command, path], source, { documentLimits: { xmlPartBytes: 64 } });
      expect(output.result.exitCode, output.stderr).toBe(4);
      expect(pulls).toBe(chunkSize === 32 ? 3 : 1);
      expect(closed).toBe(1);
      expect(output.returned).toHaveBeenCalledOnce();
      expect(parse).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(output.opened).toEqual(path === "-" ? [] : ["/source.json"]);
      expect(JSON.parse(output.stdout)).toMatchObject({ ok: false, errors: [{ code: "limit-exceeded" }] });
    });
  }

  it(`admits valid JSON exactly at the limit from ${path}`, async () => {
    const content = { version: 1, blocks: [] };
    const bytes = encoder.encode(JSON.stringify(content).padEnd(64));
    const create = vi.spyOn(creation, "executeCreateCommand").mockResolvedValue(encoder.encode("{}\n"));
    const output = await run(["create", "--content-file", path], {
      async *[Symbol.asyncIterator]() { yield bytes.subarray(0, 32); yield bytes.subarray(32); }
    }, { documentLimits: { xmlPartBytes: 64 } });
    expect(output.result.exitCode, output.stderr).toBe(0);
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]![0].options.content).toEqual(content);
  });

  it(`preserves a tighter archive limit for JSON from ${path}`, async () => {
    let pulls = 0;
    let closed = 0;
    const output = await run(["create", "--content-file", path], {
      async *[Symbol.asyncIterator]() {
        try {
          for (let index = 0; index < 5; index++) { pulls++; yield encoder.encode(" ".repeat(32)); }
        } finally { closed++; }
      }
    }, { limits: { maxArchiveBytes: 64 }, documentLimits: { xmlPartBytes: 128 } });
    expect(output.result.exitCode, output.stderr).toBe(4);
    expect(pulls).toBe(3);
    expect(closed).toBe(1);
  });

  it(`awaits JSON source cleanup on cancellation from ${path}`, async () => {
    const controller = new AbortController();
    let closed = 0;
    const create = vi.spyOn(creation, "executeCreateCommand");
    const output = await run(["create", "--content-file", path], {
      async *[Symbol.asyncIterator]() {
        try {
          yield encoder.encode(" ".repeat(32));
          controller.abort();
          yield encoder.encode(" ".repeat(32));
        } finally {
          await Promise.resolve();
          closed++;
        }
      }
    }, { documentLimits: { xmlPartBytes: 64 } }, controller.signal);
    expect(output.result.exitCode).toBe(130);
    expect(closed).toBe(1);
    expect(output.returned).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });
}
