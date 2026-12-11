import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, mkdirFusePath, openFuseFile, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createQuotaFuseFileSystem, type FuseQuotaOptions } from "@poe-code/safe-fs/fs/quota";
import type { FuseFileHandle } from "@poe-code/safe-fs/contracts";
import { PdfDocument, extractDocumentImages } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, runSofficeFileCli } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-publication/pandoc-textbox_image.docx", import.meta.url)));
const saved = new TextEncoder().encode("existing destination");
const quotas: readonly [string, FuseQuotaOptions | undefined][] = [
  ["bare", undefined], ["empty quota", {}], ["byte quota", { maxBytes: 16 * 1024 * 1024 }], ["handle quota", { maxOpenFiles: 8 }]
];

for (const factory of [createSofficeCommand, createLibreofficeCommand]) {
  for (const [label, quota] of quotas) for (const existing of [false, true]) {
    it(`${factory.name} publishes textbox PDF (${label}, existing=${existing})`, async () => {
      const backing = createMemoryFuseFileSystem();
      const core = quota ? createQuotaFuseFileSystem(backing, quota) : backing;
      const handles = new Set<FuseFileHandle>();
      let publishing = false, writes = 0, largest = 0;
      const fs = { ...core,
        async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
          assert.equal(publishing, false, "publication must not acquire scratch storage");
          const file = await core.createAnonymous!(...args);
          handles.add(file.fh);
          return file;
        },
        async write(...args: Parameters<NonNullable<typeof core.write>>) {
          assert.equal(publishing, false, "publication must not flush dirty retained pages");
          if (handles.has(args[1])) writes++;
          return core.write!(...args);
        },
        async release(...args: Parameters<typeof core.release>) {
          await core.release(...args);
          handles.delete(args[1]);
        },
        async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
          publishing = true;
          const source = (async function* () {
            for await (const bytes of args[2]) { largest = Math.max(largest, bytes.length); yield bytes; }
          })();
          try { return await core.publish!(args[0], args[1], source, args[3]); }
          finally { publishing = false; }
        }
      };
      try {
        await writeFuseFile(fs, "/input.docx", input);
        if (existing) await writeFuseFile(fs, "/input.pdf", saved);
        const command = factory();
        const result = await command.execute({
          command: command.name, cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"]),
          signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
        });
        assert.equal(result.exitCode, 0);
        const bytes = await readFuseFile(fs, "/input.pdf");
        const pdf = PdfDocument.load(bytes);
        assert.ok(pdf.extractText().includes("The image is below."));
        assert.ok(pdf.extractText().includes("The image is above."));
        assert.equal(extractDocumentImages(pdf.cos).length, 1);
        assert.ok(writes > 0, "fixture must exercise spilled storage");
        assert.ok(largest > 0 && largest <= 16384);
        assert.equal(handles.size, 0);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
      } finally { await core.destroy(); if (quota) await backing.destroy(); }
    });
  }
}

for (const mode of ["stage-write", "stage-flush", "source-read", "source-eof", "sink", "cancel-stage", "cancel-publish", "timeout", "stdout", "bytes", "handles"] as const) {
  for (const existing of [false, true]) it(`preserves source and destination on ${mode} (existing=${existing})`, async () => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
    const original = new Uint8Array(defaultStorageCacheBytes + 16384).fill(65);
    await writeFuseFile(backing, "/input.txt", original);
    await mkdirFusePath(backing, "/out");
    if (existing) await writeFuseFile(backing, "/out/input.txt", saved);
    const core = createQuotaFuseFileSystem(backing, mode === "bytes" ? { maxBytes: original.length + Math.ceil((original.length + 8) / 16384) * 16384 + saved.length + 16384 } : mode === "handles" ? { maxOpenFiles: 2 } : {});
    const handles = new Set<FuseFileHandle>();
    let publishing = false, staging = false, created = 0;
    let held: Awaited<ReturnType<typeof openFuseFile>> | undefined;
    const fs = { ...core,
      async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
        const file = await core.createAnonymous!(...args);
        created++; handles.add(file.fh);
        return file;
      },
      async release(...args: Parameters<typeof core.release>) {
        await core.release(...args); handles.delete(args[1]);
      },
      async write(...args: Parameters<NonNullable<typeof core.write>>) {
        if (staging && handles.has(args[1])) {
          if (mode === "stage-write") throw failure;
          if (mode === "cancel-stage") controller.abort(failure);
        }
        // Exercise short writes without changing the staging chunk bound.
        return core.write!(args[0], args[1], args[2], args[3].subarray(0, 4096), args[4]);
      },
      async flush(...args: Parameters<NonNullable<typeof core.flush>>) {
        if (staging && mode === "stage-flush") throw failure;
        await core.flush?.(...args);
      },
      async read(...args: Parameters<typeof core.read>) {
        if (publishing) {
          if (mode === "source-read") throw failure;
          if (mode === "source-eof") return new Uint8Array();
          if (mode === "cancel-publish") controller.abort(failure);
          if (mode === "timeout") {
            const timeout = setTimeout(() => controller.abort(failure), 0);
            try { await new Promise<void>(resolve => controller.signal.addEventListener("abort", () => resolve(), { once: true })); }
            finally { clearTimeout(timeout); }
          }
        }
        return core.read(args[0], args[1], args[2], Math.min(args[3], 4096), args[4]);
      },
      async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
        publishing = true;
        const source = (async function* () {
          for await (const bytes of args[2]) { yield bytes; if (mode === "sink") throw failure; }
        })();
        try { return await core.publish!(args[0], args[1], source, args[3]); }
        finally { publishing = false; }
      }
    };
    try {
      await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "--outdir", "/out", "/input.txt"], {
        filesystem: fs, signal: controller.signal,
        stdout: { async write() {
          staging = true;
          if (mode === "stdout") throw failure;
          if (mode === "handles") held = await openFuseFile(core, "/input.txt", { flag: "r" });
        } }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      }), error => mode === "bytes" || mode === "handles" || mode === "source-eof"
        ? error instanceof Error && "code" in error && error.code === (mode === "bytes" ? "ENOSPC" : mode === "handles" ? "EMFILE" : "EIO")
        : error === failure);
      assert.equal(handles.size, 0);
      if (mode !== "stdout" && mode !== "handles") assert.ok(created > 0);
      assert.deepEqual(await readFuseFile(backing, "/input.txt"), original);
      if (existing) assert.deepEqual(await readFuseFile(backing, "/out/input.txt"), saved);
      else await assert.rejects(readFuseFile(backing, "/out/input.txt"), { code: "ENOENT" });
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.txt", "out"]);
      assert.deepEqual((await readFuseDirectory(backing, "/out")).map(entry => new TextDecoder().decode(entry.name)), existing ? ["input.txt"] : []);
    } finally { await held?.release(); await core.destroy(); await backing.destroy(); }
  });
}

for (const fixture of ["pandoc-textbox_image.docx", "tiny-picture.docx", "text.txt"]) it(`publishes ${fixture} to a mounted filesystem`, async () => {
  const backing = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  // The destination supports publication but cannot host anonymous scratch.
  const output = { ...destination }; delete output.createAnonymous;
  const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/out", core: output, readOnly: false }]);
  const fs = createQuotaFuseFileSystem(mounted, { maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8 });
  const bytes = fixture === "text.txt" ? new TextEncoder().encode("Text-only PDF control") : new Uint8Array(readFileSync(new URL(`./fixtures/pdf-publication/${fixture}`, import.meta.url)));
  try {
    await writeFuseFile(fs, "/" + fixture, bytes);
    await mkdirFusePath(fs, "/scratch");
    const result = await runSofficeFileCli(["--convert-to", "pdf", "--outdir", "/out", "/" + fixture], {
      filesystem: fs, env: { TMPDIR: "/scratch" }, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/out/" + fixture.slice(0, fixture.lastIndexOf(".")) + ".pdf"));
    if (fixture === "text.txt") assert.equal(pdf.extractText().trim(), "Text-only PDF control");
    else {
      assert.equal(extractDocumentImages(pdf.cos).length, 1);
      if (fixture === "pandoc-textbox_image.docx") {
        assert.ok(pdf.extractText().includes("The image is below."));
        assert.ok(pdf.extractText().includes("The image is above."));
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/" + fixture), bytes);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await fs.destroy(); await mounted.destroy(); await backing.destroy(); await destination.destroy(); }
});

it("keeps small output working without anonymous storage", async () => {
  const fs = createMemoryFuseFileSystem(); delete fs.createAnonymous;
  try {
    await writeFuseFile(fs, "/input.txt", new TextEncoder().encode("small output".repeat(5000)));
    const result = await runSofficeFileCli(["--convert-to", "txt", "--outdir", "/out", "/input.txt"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/input.txt")), "small output".repeat(5000));
  } finally { await fs.destroy(); }
});

for (const fail of [false, true]) for (const existing of [false, true]) it(`streams spilled output across mounts with short I/O (failure=${fail}, existing=${existing})`, async () => {
  const backing = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem(), failure = new Error("mounted sink failure");
  const original = new Uint8Array(defaultStorageCacheBytes + 16384).fill(65);
  const output = { ...destination,
    async publish(...args: Parameters<NonNullable<typeof destination.publish>>) {
      const source = (async function* () {
        for await (const bytes of args[2]) { yield bytes; if (fail) throw failure; }
      })();
      return destination.publish!(args[0], args[1], source, args[3]);
    }
  };
  delete output.createAnonymous;
  const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/out", core: output, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mounted, { maxOpenFiles: 4 });
  const handles = new Set<FuseFileHandle>();
  let created = 0;
  const fs = { ...quota,
    async createAnonymous(...args: Parameters<NonNullable<typeof quota.createAnonymous>>) {
      const file = await quota.createAnonymous!(...args); created++; handles.add(file.fh); return file;
    },
    async release(...args: Parameters<typeof quota.release>) {
      await quota.release(...args); handles.delete(args[1]);
    },
    async write(...args: Parameters<NonNullable<typeof quota.write>>) {
      return quota.write!(args[0], args[1], args[2], args[3].subarray(0, 4096), args[4]);
    },
    async read(...args: Parameters<typeof quota.read>) {
      return quota.read(args[0], args[1], args[2], Math.min(args[3], 4096), args[4]);
    }
  };
  try {
    await writeFuseFile(fs, "/input.txt", original);
    if (existing) await writeFuseFile(fs, "/out/input.txt", saved);
    const execution = runSofficeFileCli(["--convert-to", "txt", "--outdir", "/out", "/input.txt"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    if (fail) await assert.rejects(execution, error => error === failure);
    else assert.equal((await execution).exitCode, 0);
    assert.ok(created >= 2, "retain source pages and stage output on the caller filesystem");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), original);
    if (!fail || existing) assert.deepEqual(await readFuseFile(fs, "/out/input.txt"), fail ? saved : original);
    else await assert.rejects(readFuseFile(fs, "/out/input.txt"), { code: "ENOENT" });
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.txt"]);
  } finally { await quota.destroy(); await mounted.destroy(); await backing.destroy(); await destination.destroy(); }
});
