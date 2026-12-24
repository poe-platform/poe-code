import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand, layoutGraph, parseDot } from "./index.js";
import { imageMap, postscript } from "./vector-output.js";

const source = 'digraph G { a [URL="/a",label="é🦋"]; b [URL="/b",label="Item 1"]; }';

async function run(args: string[], input = source, maxOutputBytes = 16777216) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
  let stdout = "",
    stderr = "";
  const encoded: string[] = [];
  const encode = TextEncoder.prototype.encode;
  const observer = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function (
    this: TextEncoder,
    text
  ) {
    encoded.push(text ?? "");
    return encode.call(this, text);
  });
  try {
    const result = await layoutCommand("neato", { limits: { maxOutputBytes } }).execute({
      command: "neato",
      args: createCommandArguments(args).args,
      cwd: "/",
      env: {},
      fs,
      signal: new AbortController().signal,
      stdin: toByteSource(input),
      stdout: {
        async write(bytes) {
          stdout += new TextDecoder().decode(bytes);
        }
      },
      stderr: {
        async write(bytes) {
          stderr += new TextDecoder().decode(bytes);
        }
      }
    });
    return {
      ...result,
      stdout,
      stderr,
      encoded,
      file: new TextDecoder().decode(await readFuseFile(fs, "/out"))
    };
  } finally {
    observer.mockRestore();
  }
}

for (const format of ["tk", "svg", "ps", "pic", "cmapx", "fig", "pov"]) {
  test(`${format} rejects before encoding the full vector output`, async () => {
    const baseline = await run([`-T${format}`]);
    expect(baseline.exitCode, baseline.stderr).toBe(0);
    const size = new TextEncoder().encode(baseline.stdout).length;
    for (const maxOutputBytes of [16, size - 1]) {
      const rejected = await run([`-T${format}`, "-o", "/out"], source, maxOutputBytes);
      expect(rejected).toMatchObject({
        exitCode: 1,
        stdout: "",
        file: "keep",
        stderr: expect.stringContaining("output byte limit exceeded")
      });
      expect(rejected.encoded).not.toContain(baseline.stdout);
    }
    expect(await run([`-T${format}`], source, size)).toMatchObject({
      exitCode: 0,
      stdout: baseline.stdout,
      stderr: ""
    });
  });

  test(`${format} subtracts prior graphs and jobs before serializing`, async () => {
    const baseline = await run([`-T${format}`]);
    const size = new TextEncoder().encode(baseline.stdout).length;
    for (const [args, input] of [
      [[`-T${format}`], source + source],
      [[`-T${format}`, `-T${format}`, "-o", "/out", "-o", "-"], source]
    ] as const) {
      const rejected = await run([...args], input, size + 16);
      expect(rejected).toMatchObject({ exitCode: 1, stdout: "", file: "keep" });
      expect(rejected.encoded.filter((text) => text === baseline.stdout)).toHaveLength(1);
      const exact = await run([...args], input, size * 2);
      expect(exact).toMatchObject({
        exitCode: 0,
        stderr: "",
        stdout: args.length === 1 ? baseline.stdout.repeat(2) : baseline.stdout
      });
    }
  });
}

for (const [format, render] of [
  ["ps", postscript],
  ["cmapx", imageMap]
] as const) {
  test(`${format} stops traversing once its output allowance is exhausted`, () => {
    const graph = layoutGraph(parseDot(source));
    Object.defineProperty(graph, "nodes", {
      get() {
        throw new Error("visited rejected graph");
      }
    });
    expect(() => render(graph, format, 16)).toThrow("output byte limit exceeded");
  });

  test(`${format} counts escaped Unicode text across chunk boundaries`, () => {
    const graph = layoutGraph(parseDot(source));
    graph.nodes[0]!.attributes.label = 'é🦋<&"'.repeat(220);
    const expected = render(graph, format);
    const bytes = new TextEncoder().encode(expected).length;
    expect(render(graph, format, bytes)).toBe(expected);
    expect(() => render(graph, format, bytes - 1)).toThrow("output byte limit exceeded");
  });

  test(`${format} preserves cancellation during serialization`, () => {
    const graph = layoutGraph(parseDot(source));
    let checkpoints = 0;
    render(graph, format, 16777216, () => {
      checkpoints++;
    });
    const stop = Math.floor(checkpoints / 2);
    let calls = 0;
    const reason = new Error("cancel vector serialization");
    expect(() =>
      render(graph, format, 16777216, () => {
        if (++calls === stop) throw reason;
      })
    ).toThrow(reason);
    expect(calls).toBe(stop);
  });
}
