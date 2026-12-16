import { describe, expect, it } from "vitest";
import { PdfDocument, PdfMemoryBudget, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

const doc = PdfDocument.create();
doc.addPage([10, 10]).drawImage(doc.embedRgbImage(1, 1, Uint8Array.of(12, 34, 56)), { x: 0, y: 0, width: 1, height: 1 });
const fixtures = new Map(([3, 6] as const).map(revision => [revision, {
  allowed: doc.save({ encrypt: { revision, ownerPassword: "owner", userPassword: "reader", permissions: { copy: true } } }),
  restricted: doc.save({ encrypt: { revision, ownerPassword: "owner", userPassword: "reader", permissions: { copy: false } } }),
  empty: doc.save({ encrypt: { revision, ownerPassword: "owner", userPassword: "", permissions: { copy: true } } }),
}]));

// Poppler pdfimages.cc passes ownerPW and userPW independently to PDFDoc.
// Its ENFORCE_PERMISSIONS contract returns 3 before listing or writing images.
for (const mode of ["buffered", "retained"] as const) {
  async function run(input: Uint8Array, flags: string[]) {
    const list = flags.includes("-list");
    const argv = [...flags, "in.pdf", ...(list ? [] : ["out"])];
    const files = new Map([["in.pdf", input]]);
    if (mode === "buffered") return { ...await runPdfimagesCli(argv, files), files };
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    const args = createCommandArguments(argv), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    let stdout = "", stderr = "";
    const result = await createPdfimagesCommand().execute({
      command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      memoryBudget, stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(memoryBudget.liveBytes).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name !== "scratch") files.set(name, await readFuseFile(fs, `/${name}`));
    }
    return { ...result, stdout, stderr, files };
  }

  describe(`${mode} password authentication`, () => {
    for (const [revision, inputs] of fixtures) {
      it.each([
        ["owner then bad user", inputs.restricted, ["-opw", "owner", "-upw", "wrong"]],
        ["bad user then owner", inputs.restricted, ["-upw", "wrong", "-opw", "owner"]],
        ["user then bad owner", inputs.allowed, ["-upw", "reader", "-opw", "wrong"]],
        ["bad owner then user", inputs.allowed, ["-opw", "wrong", "-upw", "reader"]],
        ["both correct", inputs.restricted, ["-opw", "owner", "-upw", "reader"]],
        ["user only", inputs.allowed, ["-upw", "reader"]],
        ["empty user fallback", inputs.empty, ["-opw", "wrong"]],
      ] as const)(`R${revision}: extracts using %s`, async (_label, input, flags) => {
        const { files, ...result } = await run(input, ["-png", ...flags]);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect([...files.keys()]).toEqual(["in.pdf", "out-000.png"]);
        expect([...decodePng(files.get("out-000.png")!).data]).toEqual([12, 34, 56, 255]);
        expect(files.get("in.pdf")).toEqual(input);
      });

      it.each([
        ["-opw", "wrong", "-upw", "wrong"],
        ["-opw", "reader"],
        ["-upw", "owner"],
      ])(`R${revision}: rejects invalid credentials %j without publishing images`, async (...flags) => {
        const { files, ...result } = await run(inputs.allowed, ["-png", ...flags]);
        expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "Command Line Error: Incorrect password\n" });
        expect([...files.keys()]).toEqual(["in.pdf"]);
      });
    }

    it.each([[], ["-q"], ["-list"], ["-list", "-q"]].map((flags: string[]) => ({ flags })))("enforces copy permission with flags $flags", async ({ flags }) => {
      const { files, ...result } = await run(fixtures.get(3)!.restricted, ["-upw", "reader", ...flags]);
      expect(result).toEqual({ exitCode: 3, stdout: "", stderr: flags.includes("-q") ? "" : "Permission Error: Copying of images from this document is not allowed.\n" });
      expect([...files.keys()]).toEqual(["in.pdf"]);
    });
  });
}

it("shares independent password handling with the synchronous API", () => {
  const result = runPdfimagesCliSync(["-opw", "owner", "-upw", "wrong", "-list", "in.pdf"], new Map([["in.pdf", fixtures.get(3)!.restricted]]));
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout.split("\n")).toHaveLength(4);
});
