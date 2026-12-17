import { build } from "esbuild";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("bundles the public Python codecs without private workspace imports", async () => {
  const result = await build({
    entryPoints: [resolve(import.meta.dirname, "../packages/safe-bash-command-csvkit/dist/codecs/python.js")],
    bundle: true, platform: "node", format: "esm", write: false, metafile: true
  });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)
    .filter(imported => !imported.path.startsWith("node:"))).toEqual([]);
  const runtime = result.outputFiles![0]!;
  const { pythonCodecs, resolveCodec } = await import(`data:text/javascript;base64,${Buffer.from(runtime.contents).toString("base64")}`);
  const { codec, encoding } = resolveCodec(pythonCodecs, "utf_16");
  const chunks = [Uint8Array.of(255), Uint8Array.of(254, 65), Uint8Array.of(0)];
  let text = "";
  for await (const part of codec.decodeStream(chunks, encoding, new AbortController().signal)) text += part;
  expect(text).toBe("A");
});
