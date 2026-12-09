import { statFusePath, accessFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { expect, it } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav, multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";

it.each(["/a".repeat(257), "/".repeat(65_537), "/" + "é".repeat(128), "/" + "x".repeat(65_536)])("admits directory paths beyond former ceilings (%#)", async path => {
  const fs = createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/",
    fetch: async url => xmlResponse(multistatus(resource(new URL(url).pathname, true))),
  });
  await expect(statFusePath(fs, path)).resolves.toMatchObject({ type: "directory" });
  await expect(accessFusePath(fs, path, 1)).resolves.toBeUndefined();
});

it.each(["/.".repeat(257) + "/file", "/".repeat(65_537) + "file", "/" + "é".repeat(128), "/" + "x".repeat(65_536)])("writes paths beyond former ceilings (%#)", async path => {
  const mock = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch });
  const data = new Uint8Array([42]);
  await writeFuseFile(fs, path, data);
  expect(mock.files.get(path.endsWith("file") ? "/file" : path)).toEqual(data);
});

it.each(["stat", "access", "writeFile"] as const)("enforces explicit path limits before %s requests", async operation => {
  let requests = 0;
  const fs = createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/",
    fetch: async () => { requests++; return xmlResponse(multistatus()); },
  });
  for (const pathLimits of [{ maxPathComponents: 1 }, { maxPathBytes: 3 }]) {
    const options = { pathLimits };
    const result = operation === "stat" ? statFusePath(fs, "/a/b", options)
      : operation === "access" ? accessFusePath(fs, "/a/b", 1, options)
      : writeFuseFile(fs, "/a/b", new Uint8Array(), options);
    await expect(result).rejects.toMatchObject({ code: "ENAMETOOLONG" });
  }
  expect(requests).toBe(0);
});
