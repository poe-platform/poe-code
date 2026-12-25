import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { sshCommands } from "../../src/commands/ssh/index.js";

for (const substitution of [false, true]) {
  test(`bundled SSH principal actions preserve files (substitution: ${substitution})`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(sshCommands()).use(printfCommands());
    t.after(() => shell.dispose());
    const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBl/ayPhbIUyxqvIOPrNXqeJvgx2spIDNAOb+os9No1h";
    await writeFuseFile(fs, "/allowed", new TextEncoder().encode(`alice ${key}\n`));
    // Recorded OpenSSH signature for the synthetic public key above.
    await writeFuseFile(fs, "/signature", new TextEncoder().encode("-----BEGIN SSH SIGNATURE-----\nU1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgGX9rI+FshTLGq8g4+s1ep4m+DHaykgM0A5v6iz02jWEAAAAEZmlsZQAAAAAAAAAGc2hhMjU2AAAAUwAAAAtzc2gtZWQyNTUxOQAAAEAZa52TAn6SvqA2o74paH3AzaCwDWnliDLQhdZKid5gbFeX8GLdk78q/DLqZJghsjcfHVNzyqN4sXoyqVpkGGUB\n-----END SSH SIGNATURE-----\n"));
    const before = await readFuseDirectory(fs, "/");
    const source = "ssh-keygen -Y match-principals -I alice -f /allowed";
    const matched = await shell.exec(substitution
      ? `for i in 1 2 3; do out=$(${source}); status=$?; done; printf '%s\\n' "$out"; exit "$status"`
      : source);
    assert.equal(matched.exitCode, 0, matched.stderr);
    assert.equal(matched.stdout, "alice\n");
    assert.equal(matched.stderr, "");
    await writeFuseFile(fs, "/allowed", new TextEncoder().encode(`alice,bob ${key}\n`));
    const find = "ssh-keygen -Y find-principals -f /allowed -s /signature";
    const found = await shell.exec(substitution ? `out=$(${find}); status=$?; printf '%s\\n' "$out"; exit "$status"` : find);
    assert.equal(found.exitCode, 0, found.stderr);
    assert.equal(found.stdout, "alice\nbob\n");
    assert.equal(found.stderr, "");
    const unknown = "ssh-keygen -Y unknown -f /new/key";
    const rejected = await shell.exec(substitution ? `out=$(${unknown}); status=$?; exit "$status"` : unknown);
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, 'ssh-keygen: unsupported operation for -Y: "unknown"\n');
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  });
}
