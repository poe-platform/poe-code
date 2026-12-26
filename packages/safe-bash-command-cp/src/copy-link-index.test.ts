import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createOverlayFuseFileSystem } from "@poe-code/safe-fs/fs/overlay";
import { linkFusePath, mkdirFusePath, readFuseFile, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type FuseInode } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

for (const view of ["memory", "overlay", "unregistered overlay", "partial overlay"] as const) {
  for (const linked of [false, true]) {
    for (const pairs of [8, 32]) {
      test(`cp archives ${pairs} ${linked ? "linked" : "independent"} pairs through ${view}`, async t => {
        const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
        const overlay = createOverlayFuseFileSystem({ lower, upper });
        // Forwarding methods alone does not register a provider's private identity.
        const fs = view === "memory" ? lower : view === "overlay" ? overlay : { ...overlay };
        try {
          await mkdirFusePath(lower, "/source");
          for (let index = 0; index < pairs; index++) {
            const bytes = new TextEncoder().encode(`data${index}\n`);
            await writeFuseFile(lower, `/source/f${index}`, bytes);
            if (linked) await linkFusePath(lower, `/source/f${index}`, `/source/l${index}`);
            else await writeFuseFile(lower, `/source/l${index}`, bytes);
            for (const name of [`f${index}`, `l${index}`]) {
              await setattrFusePath(lower, `/source/${name}`, { mode: 0o640, atimeNs: 123n, mtimeNs: 456n });
            }
          }
          if (view !== "memory" && linked) {
            const first = await resolveFusePath(fs, "/source/f0"), alias = await resolveFusePath(fs, "/source/l0");
            try {
              assert.notEqual(first.ino, alias.ino);
              assert.equal(await fs.sameInode!(first.ino, alias.ino), true);
            } finally { await first.forget(); await alias.forget(); }
          }
          if (view === "partial overlay") {
            const hidden = new Set<FuseInode>();
            // Exercise known -> unknown and unknown -> known aliases in one view.
            const lookup = fs.lookup;
            const displayDomain = {};
            fs.lookup = async (...args) => {
              const entry = await lookup(...args);
              if (["f0", "l1"].includes(new TextDecoder().decode(args[1]))) hidden.add(entry.ino);
              return { ...entry, attr: { ...entry.attr, identityDomain: displayDomain, dev: 0n, ino: 1n } };
            };
            registerFuseIdentity(fs, (ino, options) => hidden.has(ino) ? undefined : resolveFuseIdentity(overlay, ino, options));
            fs.sameInode = overlay.sameInode!;
          }
          const compare = t.mock.fn(fs.sameInode!);
          fs.sameInode = compare;
          let stderr = "";
          const result = await createCpCommand().execute({
            command: "cp", args: ["-a", "/source", "/dest"], fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
          });
          assert.deepEqual({ ...result, stderr }, { exitCode: 0, stderr: "" });
          const comparisons = compare.mock.callCount();
          for (let index = 0; index < pairs; index++) {
            for (const name of [`f${index}`, `l${index}`]) {
              const path = `/dest/${name}`;
              const stat = await statFusePath(fs, path);
              assert.equal(stat.mode! & 0o777, 0o640);
              assert.equal(stat.atimeNs, 123n);
              assert.equal(stat.mtimeNs, 456n);
              assert.equal(stat.uid, 0);
              assert.equal(stat.gid, 0);
            }
            for (const name of [`f${index}`, `l${index}`]) {
              assert.deepEqual(await readFuseFile(fs, `/dest/${name}`), new TextEncoder().encode(`data${index}\n`));
              assert.deepEqual(await readFuseFile(fs, `/source/${name}`), new TextEncoder().encode(`data${index}\n`));
            }
            const first = await resolveFusePath(fs, `/dest/f${index}`), alias = await resolveFusePath(fs, `/dest/l${index}`);
            try { assert.equal(await fs.sameInode!(first.ino, alias.ino), linked); }
            finally { await first.forget(); await alias.forget(); }
          }
          if (view === "memory" || view === "overlay") {
            assert.ok(comparisons <= (linked ? 3 * pairs + 2 : 2), `${comparisons} identity comparisons for ${pairs} pairs`);
          }
        } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
      });
    }
  }
}
