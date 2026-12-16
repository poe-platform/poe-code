import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftocairoCommand, createPdftoppmCommand, runPdftocairoCli, runPdftoppmCli } from "./index.js";

function fixture(kind: "text" | "vector" | "type3") {
  const doc = PdfDocument.create(), page = doc.addPage([64, 32]);
  if (kind === "text") page.drawText("Hello", { x: 2.3, y: 18.2, size: 10 });
  else if (kind === "vector") page.setRawContentStream("0 g 1.13 1.21 m 61.73 9.26 l 4.18 15.12 l h f");
  else {
    const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ T3: cosDict({
      Type: cosName("Font"), Subtype: cosName("Type3"), FontBBox: numbers([0, 0, 1000, 1000]),
      FontMatrix: numbers([0.001, 0, 0, 0.001, 0, 0]), FirstChar: cosNumber(65), LastChar: cosNumber(65),
      Widths: numbers([1000]), Encoding: cosDict({ Differences: cosArray([cosNumber(65), cosName("A")]) }),
      CharProcs: cosDict({ A: doc.cos.allocateObject(cosStream(new TextEncoder().encode("1000 0 d0 0 0 1000 1000 re f"), { compress: false })) })
    }) }) }));
    page.setRawContentStream("BT /T3 8 Tf 2 18 Td (A) Tj ET");
  }
  return doc.save();
}

async function render(input: Uint8Array, flags: string[], cairo = false) {
  const args = ["-png", "-singlefile", "-r", "72", ...flags, "in.pdf", "out"];
  const files = new Map([["in.pdf", input]]);
  const result = await (cairo ? runPdftocairoCli : runPdftoppmCli)(args, files);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("");
  expect([...files.keys()]).toEqual(["in.pdf", "out.png"]);
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.pdf", input);
    const carrier = createCommandArguments(args);
    const command = cairo ? createPdftocairoCommand() : createPdftoppmCommand();
    expect((await command.execute({ command: command.name, args: carrier.args, argumentValues: carrier,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { throw new Error("Unexpected stdout"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    })).exitCode).toBe(0);
    expect(Buffer.concat(stderr).toString()).toBe(result.stderr);
    expect(decodePng(await readFuseFile(fs, "/out.png"))).toEqual(decodePng(files.get("out.png")!));
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
  return { pixels: decodePng(files.get("out.png")!).data, stderr: result.stderr };
}

// Recorded with Poppler 24.02.0 / Cairo 1.18.0. Cairo image surfaces use gray
// coverage even for subpixel fonts; modes are hints, not seven unique images.
it("honors FreeType disabling while preserving Type3 painting and quiet mode", async () => {
  const input = fixture("text"), enabled = await render(input, ["-freetype", "yes"]);
  expect(enabled.pixels.some(value => value !== 255)).toBe(true);
  expect(enabled.stderr).toBe("");
  expect(await render(input, [])).toEqual(enabled);
  const disabled = await render(input, ["-freetype", "no"]);
  expect(disabled.pixels.every(value => value === 255)).toBe(true);
  expect(disabled.stderr).toBe("Syntax Error: Couldn't create a font for 'Helvetica'\n");
  expect(await render(input, ["-q", "-freetype", "no"])).toEqual({ ...disabled, stderr: "" });
  const type3 = fixture("type3");
  expect(await render(type3, ["-freetype", "no"])).toEqual(await render(type3, ["-freetype", "yes"]));
});

it.each(["text", "vector"] as const)("preserves Cairo antialias mode behavior for %s", async kind => {
  const input = fixture(kind), modes = new Map<string, Uint8Array>();
  for (const mode of ["default", "none", "gray", "subpixel", "fast", "good", "best"]) {
    const result = await render(input, ["-antialias", mode], true);
    expect(result.stderr).toBe("");
    modes.set(mode, result.pixels);
  }
  expect(modes.get("none")).not.toEqual(modes.get("default"));
  expect(modes.get("gray")).toEqual(modes.get("default"));
  expect(modes.get("good")).toEqual(modes.get("default"));
  if (kind === "text") {
    expect(modes.get("fast")).toEqual(modes.get("default"));
    expect(modes.get("subpixel")).not.toEqual(modes.get("gray"));
    expect(modes.get("best")).not.toEqual(modes.get("gray"));
  } else {
    expect(modes.get("fast")).not.toEqual(modes.get("default"));
    expect(modes.get("subpixel")).toEqual(modes.get("default"));
    expect(modes.get("best")).toEqual(modes.get("default"));
  }
});
