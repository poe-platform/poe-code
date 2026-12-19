import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";
import { pdfimagesCommands } from "../../src/commands/pdfimages/index.js";
import { setup } from "../shell/helpers.js";

for (const name of ["pdftoppm", "pdftocairo", "pdfimages"]) {
  test(`${name} shares Shell memory admission and cleans up failed readers`, async t => {
    const { shell, fs, commands } = setup({ cwd: "/", env: { TMPDIR: "/scratch" } });
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    shell.use(pdftoppmCommands({ limits: { memoryBytes: 32 * 1024 * 1024 } })).use(pdfimagesCommands({ limits: { memoryBytes: 32 * 1024 * 1024 } }));
    const doc = PdfDocument.create();
    const image = doc.embedRgbImage(2, 2, new Uint8Array(12).fill(80));
    doc.addPage([2, 2]).drawImage(image, { x: 0, y: 0, width: 2, height: 2 });
    const input = doc.save(), original = new TextEncoder().encode("KEEP");
    const flags = name === "pdfimages" ? ["-png"] : ["-png", "-singlefile", "-r", "72"];
    const destination = name === "pdfimages" ? "/out-000.png" : "/out.png";
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    const maximum = 34 * 1024 * 1024 + 123;
    for (const stdin of [false, true]) {
      const args = [...flags, stdin ? "-" : "/in.pdf", "/out"];
      const script = [name, ...args].join(" ");
      const options = stdin ? { stdin: input } : {};
      await writeFuseFile(fs, destination, original);
      for (const maxMemoryBytes of [0, 2048]) {
        await assert.rejects(shell.exec(script, { ...options, limits: { maxMemoryBytes } }), /memory/i);
        assert.deepEqual(await readFuseFile(fs, destination), original);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      }
      const result = await shell.exec(script, { ...options, limits: { maxMemoryBytes: maximum } });
      assert.equal(result.exitCode, 0, result.stderr);
      const output = await readFuseFile(fs, destination);
      const image = decodePng(output);
      assert.equal(image.width, 2);
      assert.equal(image.height, 2);
      assert.deepEqual(image.data, Uint8Array.from({ length: 16 }, (_, index) => index % 4 === 3 ? 255 : 80));

      let live = 0, reservations = 0, held = 0, cancel = false;
      let controller = new AbortController();
      const reason = new Error("cancel admitted PDF reader");
      commands.register({ name: "read-pdf", async execute(context) {
        const budget = context.memoryBudget;
        assert.ok(budget);
        const reserve = budget.reserve.bind(budget);
        const releaseHeld = reserve(held);
        budget.reserve = bytes => {
          const release = reserve(bytes);
          live += bytes;
          reservations++;
          if (cancel && bytes > 0) controller.abort(reason);
          let released = false;
          return () => { if (!released) { released = true; live -= bytes; } release(); };
        };
        try { return await context.invoke!(name, args); }
        finally { budget.reserve = reserve; releaseHeld(); }
      } }, { replace: true });
      for (const mode of ["zero", "held", "success", "cancel"]) {
        await writeFuseFile(fs, destination, original);
        held = mode === "zero" ? 0 : mode === "held" ? maximum - 2048 : 123;
        cancel = mode === "cancel";
        reservations = 0;
        controller = new AbortController();
        const run = shell.exec("read-pdf", { ...options, signal: controller.signal, limits: { maxMemoryBytes: mode === "zero" ? 0 : maximum } });
        if (mode === "success") {
          assert.equal((await run).exitCode, 0);
          assert.ok(reservations > 0);
          assert.deepEqual(await readFuseFile(fs, destination), output);
        } else {
          await assert.rejects(run, mode === "cancel" ? /cancel admitted PDF reader/ : /memory/i);
          assert.deepEqual(await readFuseFile(fs, destination), original);
        }
        assert.equal(live, 0);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      }
      assert.equal((await shell.exec(script, { ...options, limits: { maxMemoryBytes: maximum } })).exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, destination), output);
    }
  });
}
