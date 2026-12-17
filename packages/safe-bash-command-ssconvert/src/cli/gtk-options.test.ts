import { describe, expect, it } from "vitest";
import { Volume } from "memfs";
import { createEngine, runCommand, type SsconvertLimits } from "../index.js";
import { parseCommand } from "./parser.js";

// Gnumeric 1.12.61: docs/ssconvert/reference-profile.json, cliObservations 31–38.
// The virtual module namespace is empty; omit native log timestamps for replay.
const moduleMessage = 'Gtk-Message: Failed to load module "missing"\n';

function fixture(limits: Partial<SsconvertLimits> = {}) {
  const volume = Volume.fromJSON({ "/in.csv": "Name,Amount\nitem,2\n", "/untouched": "keep" });
  const accesses: string[] = [], channels: { channel: string; text: string }[] = [];
  const controller = new AbortController();
  const engine = createEngine({
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1024, outputBytes: 1024, cells: 20, sheets: 2, operations: 10, ...limits },
    filesystem: {
      async read(uri) { accesses.push(`read:${uri}`); return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
      async write(uri, bytes) { accesses.push(`write:${uri}`); volume.writeFileSync(uri, bytes); }
    }
  });
  const operation = {
    signal: controller.signal,
    stdout: { async write(bytes: Uint8Array) { channels.push({ channel: "stdout", text: new TextDecoder().decode(bytes) }); } },
    stderr: { async write(bytes: Uint8Array) { channels.push({ channel: "stderr", text: new TextDecoder().decode(bytes) }); } }
  };
  return { volume, accesses, channels, controller, engine, operation };
}

describe("headless GTK options", () => {
  it.each(["", "--display=:999", "--class=reference", "--name=reference", "--g-fatal-warnings",
    "--gtk-module=missing", "--gtk-module="])("converts with %s and preserves the input", async option => {
    const args = option ? [option] : [];
    const f = fixture();
    try {
      expect(await runCommand([...args, "/in.csv", "/out.csv"], f.engine, f.operation)).toMatchObject({ exitCode: 0 });
      expect(f.volume.toJSON()).toEqual({ "/in.csv": "Name,Amount\nitem,2\n", "/out.csv": "Name,Amount\nitem,2\n", "/untouched": "keep" });
      expect(f.channels).toEqual(args.includes("--gtk-module=missing") ? [{ channel: "stderr", text: moduleMessage }] : []);
    } finally { await f.engine.dispose(); }
  });

  it("emits module messages before version without acquiring files", async () => {
    const f = fixture();
    try {
      expect(await runCommand(["--gtk-module=missing", "--g-fatal-warnings", "--version"], f.engine, f.operation)).toEqual({ exitCode: 0 });
      expect(f.channels).toEqual([{ channel: "stderr", text: moduleMessage },
        { channel: "stdout", text: (parseCommand(["--version"]) as { stdout: string }).stdout }]);
      expect(f.accesses).toEqual([]);
    } finally { await f.engine.dispose(); }
  });

  it("keeps module occurrences, colon lists, empty fields and group aliases", () => {
    expect(parseCommand(["--g-gtk-module= missing ::second:", "--gt-gtk-module=", "--gtk-module=missing", "--version"]))
      .toMatchObject({ exitCode: 0, stderr: moduleMessage + 'Gtk-Message: Failed to load module "second"\n' + moduleMessage });
    expect(parseCommand(["--gtk-module=gail:atk-bridge", "--version"])).toEqual(parseCommand(["--version"]));
    expect(parseCommand(["--gtk-module=missing", "--unknown"]))
      .toMatchObject({ exitCode: 1, stderr: "Unknown option --unknown\nRun 'ssconvert --help' to see a full list of available command line options.\n" });
    expect(parseCommand(["--gtk-module=missing"]))
      .toMatchObject({ exitCode: 1, stderr: moduleMessage + "Usage: ssconvert [OPTION...] INFILE [OUTFILE]\n" });
  });

  it("charges module messages to the output budget before file access", async () => {
    const f = fixture({ commandOutputBytes: moduleMessage.length - 1 });
    try {
      expect(await runCommand(["--gtk-module=missing", "/in.csv", "/out.csv"], f.engine, f.operation)).toEqual({ exitCode: 1 });
      expect(f.channels).toEqual([{ channel: "stderr", text: "ssconvert output bytes limit exceeded\n" }]);
      expect(f.accesses).toEqual([]);
      expect(f.volume.existsSync("/out.csv")).toBe(false);
    } finally { await f.engine.dispose(); }
  });

  it("propagates cancellation and stderr failure before conversion", async () => {
    const f = fixture();
    const reason = { stopped: true };
    try {
      await expect(runCommand(["--gtk-module=missing", "/in.csv", "/out.csv"], f.engine,
        { ...f.operation, stderr: { async write() { throw reason; } } })).rejects.toBe(reason);
      f.controller.abort(reason);
      await expect(runCommand(["--gtk-module=missing", "/in.csv", "/out.csv"], f.engine, f.operation)).rejects.toBe(reason);
      expect(f.accesses).toEqual([]);
      expect(f.channels).toEqual([]);
    } finally { await f.engine.dispose(); }
  });
});
