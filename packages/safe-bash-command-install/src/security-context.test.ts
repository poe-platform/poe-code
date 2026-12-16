import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import type { InstallContextRequest } from "./index.js";
import { run, seed } from "./test-helpers.js";

// GNU install 9.7 documents -Z as applying to the destination and every created
// directory. The explicit host hook supplies that behavior in the virtual FS.
for (const option of [undefined, "-Z", "--context=system_u:object_r:bin_t:s0"] as const) {
  for (const directory of [false, true]) {
    test(`${option ?? "default context"} labels new ${directory ? "-d" : "-D"} ancestors without changing existing parents`, async () => {
      const fs = await seed();
      await mkdirFusePath(fs, "/existing", { mode: 0o711 });
      const requests: InstallContextRequest[] = [], owners: string[] = [];
      const result = await run([
        ...(option ? [option] : []), directory ? "-dv" : "-Dv", "-m700", "-o42",
        ...(!directory ? ["source"] : []), "existing/new/nested/target",
      ], fs, {
        chown(path) { assert.ok(typeof path === "string"); owners.push(path); },
        securityContext: { enabled: true, async apply(request, context) {
          assert.ok(typeof request.path === "string");
          // Each ancestor is labeled before its child is created.
          if (request.path !== "/existing/new/nested/target") {
            await assert.rejects(statFusePath(context.fs, `${request.path}/${request.path.endsWith("new") ? "nested" : "target"}`), { code: "ENOENT" });
          }
          requests.push(request);
        } },
      });
      assert.deepEqual(result, {
        exitCode: 0,
        stdout: "install: creating directory 'existing/new'\ninstall: creating directory 'existing/new/nested'\n"
          + (directory ? "install: creating directory 'existing/new/nested/target'\n" : "'source' -> 'existing/new/nested/target'\n"),
        stderr: "",
      });
      const explicit = option?.startsWith("--context=");
      assert.deepEqual(requests, ["/existing/new", "/existing/new/nested", "/existing/new/nested/target"].map(path => ({
        path, mode: explicit ? "explicit" : "default",
        ...(explicit ? { label: "system_u:object_r:bin_t:s0" } : {}),
        ...(!directory && path.endsWith("/target") ? { source: "/source" } : {}),
      })));
      assert.deepEqual(owners, ["/existing/new/nested/target"]);
      for (const [path, mode] of [["/existing", 0o711], ["/existing/new", 0o755], ["/existing/new/nested", 0o755], ["/existing/new/nested/target", 0o700]] as const) {
        assert.equal((await statFusePath(fs, path)).mode! & 0o7777, mode);
      }
      if (!directory) assert.deepEqual(await readFuseFile(fs, "/existing/new/nested/target"), await readFuseFile(fs, "/source"));
    });
  }
}

test("-Dt labels each new target directory once, while -d still labels an existing target", async () => {
  const fs = await seed(), requests: InstallContextRequest[] = [];
  const options = { securityContext: { enabled: true, apply(request: InstallContextRequest) { requests.push(request); } } };
  assert.deepEqual(await run(["-Z", "-Dt", "new/nested", "source"], fs, options), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(requests, [
    { path: "/new", mode: "default" },
    { path: "/new/nested", mode: "default" },
    { path: "/new/nested/source", mode: "default", source: "/source" },
  ]);
  requests.length = 0;
  assert.deepEqual(await run(["-Z", "-d", "new/nested"], fs, options), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(requests, [{ path: "/new/nested", mode: "default" }]);
});

test("preserve-context copies only the file context and disabled contexts never invoke the hook", async () => {
  for (const enabled of [true, false]) {
    const fs = await seed(), requests: InstallContextRequest[] = [];
    const result = await run([enabled ? "--preserve-context" : "-Z", "-D", "source", "new/nested/target"], fs, {
      securityContext: { enabled, apply(request) { requests.push(request); } },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(requests, enabled ? [{ path: "/new/nested/target", mode: "preserve", source: "/source" }] : []);
    assert.deepEqual(await readFuseFile(fs, "/new/nested/target"), await readFuseFile(fs, "/source"));
  }
});

test("ancestor context failure stops installation before creating children", async () => {
  const fs = await seed(), requests: InstallContextRequest[] = [];
  assert.deepEqual(await run(["-Z", "-D", "source", "new/nested/target"], fs, {
    securityContext: { enabled: true, apply(request) { requests.push(request); throw new Error("context denied"); } },
  }), { exitCode: 1, stdout: "", stderr: "install: cannot create directory 'new': context denied\n" });
  assert.deepEqual(requests, [{ path: "/new", mode: "default" }]);
  assert.equal((await statFusePath(fs, "/new")).mode! & 0o7777, 0o755);
  await assert.rejects(statFusePath(fs, "/new/nested"), { code: "ENOENT" });
  assert.equal((await statFusePath(fs, "/source")).size, 5n);
});

test("cancellation during ancestor labeling preserves the reason and stops before child creation", async () => {
  const fs = await seed(), controller = new AbortController(), reason = new Error("cancel context");
  await assert.rejects(run(["-Z", "-D", "source", "new/nested/target"], fs, {
    securityContext: { enabled: true, apply() { controller.abort(reason); } },
  }, { signal: controller.signal }), error => error === reason);
  await assert.rejects(statFusePath(fs, "/new/nested"), { code: "ENOENT" });
});
