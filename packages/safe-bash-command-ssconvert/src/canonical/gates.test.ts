import { describe, expect, it } from "vitest";
import { Volume } from "memfs";
import { createEngine, runCommand, type EngineConfig } from "../index.js";

describe("canonical shared command engine corpus", () => {
  function fixture() {
    const volume = Volume.fromJSON({ "/in.original": "red,blue\n" });
    const config: EngineConfig = {
      codecs: [{ id: "original", description: "Original byte fixture", extensions: ["original"],
        probeContent: () => true,
        async read(bytes) { return { sheets: [{ id: "s", name: "Sheet", cells: [
          { row: 0, column: 0, value: { kind: "string", value: new TextDecoder().decode(bytes) } }
        ] }] }; },
        async write(book) { const value = book.sheets[0]!.cells[0]!.value;
          return new TextEncoder().encode(value.kind === "string" ? value.value : ""); }
      }], environment: { env: { LC_ALL: "C", TZ: "UTC" }, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 100, outputBytes: 1000, cells: 10, sheets: 2, operations: 10 },
      filesystem: {
        async read(uri, signal) { signal.throwIfAborted(); return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
        async write(uri, bytes, signal) { signal.throwIfAborted(); volume.writeFileSync(uri, bytes); }
      }
    };
    return { volume, engine: createEngine(config) };
  }
  it("preserves command and SDK conversion bytes and namespace", async () => {
    const cli = fixture(), sdk = fixture(), stdout: number[] = [], stderr: number[] = [];
    const operation = { signal: new AbortController().signal };
    const result = await runCommand(["-I", "original", "-T", "original", "/in.original", "/out.original"], cli.engine,
      { ...operation, stdout: { async write(bytes) { stdout.push(...bytes); } }, stderr: { async write(bytes) { stderr.push(...bytes); } } });
    const direct = await sdk.engine.convert({ input: { kind: "resource", uri: "/in.original" },
      destination: { kind: "resource", uri: "/out.original" }, importType: "original", exportType: "original" }, operation);
    expect(result.exitCode).toBe(0);
    expect(direct.exitCode).toBe(0);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
    expect(cli.volume.toJSON()).toEqual({ "/in.original": "red,blue\n", "/out.original": "red,blue\n" });
    expect(cli.volume.toJSON()).toEqual(sdk.volume.toJSON());
  });
  it("rejects parser errors before file reads and preserves exact diagnostics and status", async () => {
    const { volume, engine } = fixture(), stderr: number[] = [];
    const result = await runCommand(["--unknown", "/absent", "/out.original"], engine,
      { signal: new AbortController().signal, stdout: { async write() { throw new Error("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(...bytes); } } });
    expect(result.exitCode).toBe(1);
    expect(stderr).toEqual([...new TextEncoder().encode("Unknown option --unknown\nRun 'ssconvert --help' to see a full list of available command line options.\n")]);
    expect(volume.toJSON()).toEqual({ "/in.original": "red,blue\n" });
  });
  it("honors cancellation before command dispatch and leaves the namespace unchanged", async () => {
    const { volume, engine } = fixture(), controller = new AbortController();
    controller.abort(new Error("original cancellation"));
    await expect(runCommand(["/in.original", "/out.original"], engine, { signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write() {} } })).rejects.toThrow("original cancellation");
    expect(volume.toJSON()).toEqual({ "/in.original": "red,blue\n" });
  });
});
