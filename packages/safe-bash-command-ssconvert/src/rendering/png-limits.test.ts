import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createEngine, createResourceIO, runCommand } from "../index.js";
import { readGnumeric } from "../codecs/gnumeric.js";

// Solid 128 × 128 Gnumeric graph from the compressed PNG output-limit reproduction.
const source = `<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Background</g:Name><g:Objects><g:SheetObjectGraph Name="Solid" AnchorMode="2" ObjectBound="A1:A1" ObjectOffset="0 0 128 128"><GogObject type="GogGraph"><property name="style" type="GogStyle"><line dash="none" auto-dash="0"/><fill type="pattern" auto-type="0" is-auto="0"><pattern type="solid" back="12:34:56:FF" fore="0:0:0:FF" auto-pattern="0"/></fill></property></GogObject></g:SheetObjectGraph></g:Objects><g:Cells/></g:Sheet></g:Sheets></g:Workbook>`;

it("publishes identical compressed graphs at exact and doubled limits, but no partial file one byte short", async () => {
  let expected: Uint8Array | undefined;
  for (const outputBytes of [100000, 361, 722, 360]) {
    const volume = Volume.fromJSON({ "/original": source });
    const engine = createEngine({
      codecs: [{ id: "original", description: "Solid graph", extensions: [], probeContent: () => true,
        async read(bytes, context) { return readGnumeric(bytes, context); } }],
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
      filesystem: createResourceIO({ cwd: "/", filesystem: {
        async read(path: string) { return [new Uint8Array(volume.readFileSync(path) as Uint8Array)]; },
        async write(path: string, bytes) { volume.writeFileSync(path, bytes); }
      } })
    });
    const stderr: string[] = [];
    const result = await runCommand(["--export-graphs", "-T", "png", "-O", "resolution=72", "/original", "/solid-%n.png"], engine, {
      signal: new AbortController().signal, stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(new TextDecoder().decode(bytes)); } }
    });
    if (outputBytes === 360) {
      expect(result.exitCode).toBe(1);
      expect(stderr).toEqual(["ssconvert image output bytes limit exceeded\n"]);
      expect(volume.toJSON()).toEqual({ "/original": source });
    } else {
      expect(result.exitCode).toBe(0);
      expect(stderr).toEqual([]);
      const bytes = new Uint8Array(volume.readFileSync("/solid-0.png") as Uint8Array);
      expected ??= bytes;
      expect(bytes.length).toBe(361);
      expect(bytes).toEqual(expected);
    }
  }
});
