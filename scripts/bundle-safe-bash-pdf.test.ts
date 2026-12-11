import path from "node:path";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { Miniflare } from "miniflare";
import { packageRoot, publishedOptions } from "./safe-bash-published.fixture.js";

import { workerdBundle } from "./workerd-bundle.fixture.js";

it.each(["browser", "workerd"] as const)("writes and reads encrypted PDFs with shared WASM in %s", async condition => {
  const contents = `import { PdfDocument } from "@poe-code/pdf-ast";
    export function result() {
      return [3, 6].map(revision => {
        const doc = PdfDocument.create();
        doc.addPage().drawText("Shared Rust PDF crypto", { x: 20, y: 30 });
        const bytes = doc.save({ encrypt: { revision, userPassword: "reader", ownerPassword: "owner" } });
        const text = ["reader", "owner"].map(password => PdfDocument.load(bytes, { password }).extractText());
        let rejected = false;
        try { PdfDocument.load(bytes, { password: "wrong" }); } catch { rejected = true; }
        return { text, rejected };
      });
    }`;
  const bundle = await build({
    ...publishedOptions(condition),
    stdin: { contents, resolveDir: packageRoot },
    format: condition === "browser" ? "iife" : "esm", platform: "browser", conditions: [condition],
    ...(condition === "browser" ? {globalName: "pdf"} : {}),
    loader: { ".wasm": "copy" }, outdir: path.join(process.cwd(), "out/pdf-worker"),
  });
  const expected = [3, 6].map(() => ({text: ["Shared Rust PDF crypto", "Shared Rust PDF crypto"], rejected: true}));
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, crypto, atob, btoa, AbortSignal, AbortController, performance, queueMicrotask,
      pdf: undefined as {result(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(context.pdf!.result()).toEqual(expected);
    return;
  }
  expect(bundle.outputFiles!.some(file => file.path.endsWith(".wasm"))).toBe(true);
  const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};'),
  });
  try {
    expect(await (await runtime.dispatchFetch("https://pdf.test")).json()).toEqual(expected);
  } finally {
    await runtime.dispose();
  }
});
