import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Volume } from "memfs";
import { compileJsonSchema } from "toolcraft-schema";
import { createPptxCommandEngine } from "../src/command-engine.js";
import { createPresentation } from "safe-bash-presentation-engine/creation";
import { opaqueContext as context } from "./fixtures/opaque-deck.js";
import { inspectZip } from "./zip-reader.js";

beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());

const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="42" height="24"/>');
const emf = new Uint8Array(108);
const view = new DataView(emf.buffer);
for (const [offset, value] of [[0, 1], [4, 88], [16, 42], [20, 24], [32, 4200], [36, 2400],
  [40, 0x464d4520], [44, 0x10000], [48, 108], [52, 2], [56, 1], [72, 1920], [76, 1080],
  [80, 508], [84, 286], [88, 14], [92, 20], [104, 20]]) view.setUint32(offset!, value!, true);

it.each([["svg", "image/svg+xml", svg], ["emf", "image/emf", emf], ["emf", "image/x-emf", emf]] as const)(
  "adds and replaces %s with filename and MIME discovery parity", async (extension, type, bytes) => {
    const volume = Volume.fromJSON({
      "/deck.pptx": Buffer.from(await createPresentation({ slides: [{}] }, context)),
      [`/asset.${extension}`]: Buffer.from(bytes)
    });
    const engine = createPptxCommandEngine({ context, maxArgumentBytes: 8192, maxOutputBytes: 131072 });
    async function run(args: string[]) {
      return engine.execute({
        args: args.map(value => new TextEncoder().encode(value)), signal: new AbortController().signal,
        async readInput(path) { return new Uint8Array(volume.readFileSync(path) as Buffer); },
        async publishOutput(publication) { volume.writeFileSync(publication.outputPath, publication.bytes); }
      });
    }
    for (const extra of [[], ["--content-type", type]]) {
      const result = await run(["images", "add", "/deck.pptx", "--slide", "1", "--file", `/asset.${extension}`,
        "--width", "42000emu", "--height", "24000emu", "--output", "/out.pptx", "--json", ...extra]);
      expect(result.exitCode, new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr)).toBe(0);
      expect(JSON.parse(new TextDecoder().decode(result.stdout))).toMatchObject({ ok: true, affected: 1 });
      const image = inspectZip(volume.readFileSync("/out.pptx") as Buffer).find(part => part.name === `ppt/media/image1.${extension}`)!;
      expect(Buffer.compare(image.payload, bytes)).toBe(0);
      const replaced = await run(["images", "replace", "/out.pptx", "--slide", "1", "--image", "1", "--file", `/asset.${extension}`,
        "--content-type", type, "--output", "/replaced.pptx", "--json"]);
      expect(replaced.exitCode, new TextDecoder().decode(replaced.stdout) + new TextDecoder().decode(replaced.stderr)).toBe(0);
      expect(JSON.parse(new TextDecoder().decode(replaced.stdout))).toMatchObject({ ok: true, affected: 1 });
      volume.unlinkSync("/out.pptx");
      volume.unlinkSync("/replaced.pptx");
    }
    for (const operation of ["add", "replace"]) {
      const schemaResult = await run(["schema", "images", operation, "--json"]);
      const schema = JSON.parse(new TextDecoder().decode(schemaResult.stdout)).data.operations[`images.${operation}`];
      expect(compileJsonSchema(schema.options).validate({ slide: 1, ...(operation === "replace" ? { image: 1 } : {}),
        file: `/asset.${extension}`, contentType: type, output: "/out.pptx" }).ok).toBe(true);
    }
    volume.writeFileSync(`/asset.${extension}`, new Uint8Array([0]));
    const invalid = await run(["images", "add", "/deck.pptx", "--slide", "1", "--file", `/asset.${extension}`,
      "--width", "42000emu", "--height", "24000emu", "--output", "/out.pptx", "--json"]);
    expect(invalid.exitCode).not.toBe(0);
    expect(volume.existsSync("/out.pptx")).toBe(false);
  }
);
