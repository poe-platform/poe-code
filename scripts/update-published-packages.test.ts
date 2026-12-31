import { beforeEach, expect, it, vi } from "vitest";
import { vol, fs as memoryFs } from "memfs";
import { updatePublishedPackages } from "./update-published-packages.mjs";
vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));
const write = (file: string, value: unknown) => memoryFs.writeFileSync(file, JSON.stringify(value));
const read = (file: string) => JSON.parse(memoryFs.readFileSync(file, "utf8") as string);
beforeEach(() => {
  vol.reset();
  vol.fromJSON({
    "/repo/package.json": JSON.stringify({name:"poe-code",workspaces:["packages/local"],dependencies:{engine:"npm:@poe-platform/engine@0.0.1",local:"*",typescript:"^5.0.0"}}),
    "/repo/package-lock.json": "{}",
    "/repo/packages/safe-bash/package.json": JSON.stringify({name:"@poe-platform/safe-bash",private:true,version:"1.0.6",dependencies:{"@poe-code/safe-fs":"npm:@poe-platform/safe-fs@1.0.1",engine:"npm:@poe-platform/engine@0.0.1"},peerDependencies:{engine:"^0.0.1"},poeCode:{integration:{privateWorkspaces:{engine:{version:"0.0.1",portable:true,dependencies:{old:"1"}}}}}}),
    "/repo/packages/safe-fs/package.json": JSON.stringify({name:"@poe-code/safe-fs",private:true,version:"1.0.1"}),
    "/repo/packages/engine/package.json": JSON.stringify({name:"engine",private:true,version:"0.0.1"})
  });
});
const metadata = vi.fn(async (name: string, registry: string) => {
  const version = ["@poe-platform/safe-fs", "@poe-platform/safe-bash"].includes(name) ? "1.0.7" : "0.0.2";
  return {name,version,dist:{tarball:registry+name+"/-/"+name.split("/").at(-1)+"-"+version+".tgz"},dependencies:{new:"2"}};
});
it("updates all manifests from each owning registry, preserving local workspaces, peers and unrelated data", async () => {
  metadata.mockClear(); const refresh=vi.fn();
  await updatePublishedPackages("/repo", metadata, refresh);
  expect(metadata.mock.calls).toEqual(expect.arrayContaining([["@poe-platform/engine","https://npm.pkg.github.com/"],["@poe-platform/safe-fs","https://registry.npmjs.org/"],["@poe-platform/safe-bash","https://registry.npmjs.org/"]]));
  expect(metadata).toHaveBeenCalledTimes(3);
  expect(read("/repo/package.json").dependencies).toEqual({engine:"npm:@poe-platform/engine@0.0.1",local:"*",typescript:"^5.0.0"});
  const local=read("/repo/packages/safe-bash/package.json");
  expect(local.dependencies["@poe-code/safe-fs"]).toBe("https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.7.tgz");
  expect(local.peerDependencies).toEqual({engine:"^0.0.1"});
  expect(local.poeCode.integration.privateWorkspaces.engine).toEqual({version:"0.0.2",portable:true,dependencies:{new:"2"},devDependencies:{}});
  expect(refresh).not.toHaveBeenCalled();
});
it("writes nothing when any registry lookup fails", async () => {
  const before=vol.toJSON();const refresh=vi.fn();
  await expect(updatePublishedPackages("/repo",async()=>{throw new Error("registry 403");},refresh)).rejects.toThrow("403");
  expect(vol.toJSON()).toEqual(before);expect(refresh).not.toHaveBeenCalled();
});
it("does not downgrade a pin newer than the registry latest tag", async () => {
  const root=read("/repo/packages/safe-bash/package.json");root.dependencies.engine="npm:@poe-platform/engine@0.0.9";write("/repo/packages/safe-bash/package.json",root);
  await expect(updatePublishedPackages("/repo",metadata,vi.fn())).rejects.toThrow("newer");
  expect(read("/repo/packages/safe-bash/package.json")).toEqual(root);
});
it("rejects metadata for another package before editing", async () => {
  await expect(updatePublishedPackages("/repo",async()=>({name:"wrong",version:"1.0.0"}),vi.fn())).rejects.toThrow("metadata");
  expect(read("/repo/package.json").dependencies.engine).toBe("npm:@poe-platform/engine@0.0.1");
});
it("does not update third-party dependencies or packages outside Safe Bash's closure", async () => {
  const source=read("/repo/packages/safe-bash/package.json");source.dependencies.typescript="^5.0.0";write("/repo/packages/safe-bash/package.json",source);
  await updatePublishedPackages("/repo",metadata,vi.fn());
  expect(read("/repo/packages/safe-bash/package.json").dependencies.typescript).toBe("^5.0.0");
  expect(read("/repo/package.json").dependencies.engine).toBe("npm:@poe-platform/engine@0.0.1");
});
it("refreshes an affected package lock after all version lookups succeed", async () => {
  write("/repo/packages/safe-bash/package-lock.json",{});const refresh=vi.fn();
  await updatePublishedPackages("/repo",metadata,refresh);
  expect(refresh).toHaveBeenCalledWith("/repo/packages/safe-bash");
});

it("updates matching direct overrides before refreshing the lock", async () => {
  const file = "/repo/packages/safe-bash/package.json";
  const source = read(file);
  source.overrides = { engine: source.dependencies.engine, "@poe-code/safe-fs": source.dependencies["@poe-code/safe-fs"], "@poe-platform/safe-fs": source.dependencies["@poe-code/safe-fs"], unrelated: "1.0.0" };
  write(file, source);
  write("/repo/packages/safe-bash/package-lock.json", {});
  const refresh = vi.fn(() => {
    const updated = read(file);
    expect(updated.overrides).toEqual({ engine: updated.dependencies.engine, "@poe-code/safe-fs": updated.dependencies["@poe-code/safe-fs"], "@poe-platform/safe-fs": updated.dependencies["@poe-code/safe-fs"], unrelated: "1.0.0" });
  });
  await updatePublishedPackages("/repo", metadata, refresh);
  expect(refresh).toHaveBeenCalledOnce();
});

it("leaves engine source manifests unchanged while updating aggregate pins", async () => {
  const file="/repo/packages/engine/package.json";
  const engine=read(file);engine.dependencies={"@poe-code/safe-fs":"npm:@poe-platform/safe-fs@1.0.0"};write(file,engine);
  await updatePublishedPackages("/repo",metadata,vi.fn());
  expect(read(file)).toEqual(engine);
  expect(read("/repo/packages/safe-bash/package.json").dependencies.engine).toBe("npm:@poe-platform/engine@0.0.2");
});


it("updates every command's internal dependencies and locks without editing third-party pins", async () => {
  const command="/repo/packages/safe-bash-command-curl";
  memoryFs.mkdirSync(command,{recursive:true});
  write(command+"/package.json",{name:"safe-bash-command-curl",private:true,version:"0.0.1",dependencies:{engine:"npm:@poe-platform/engine@0.0.1",typescript:"^5.0.0"},devDependencies:{"@poe-code/safe-fs":"npm:@poe-platform/safe-fs@1.0.0"}});
  write(command+"/package-lock.json",{});
  const refresh=vi.fn();
  await updatePublishedPackages("/repo",metadata,refresh);
  expect(read(command+"/package.json")).toMatchObject({version:"0.0.1",dependencies:{engine:"npm:@poe-platform/engine@0.0.2",typescript:"^5.0.0"},devDependencies:{"@poe-code/safe-fs":"https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.7.tgz"}});
  expect(refresh).toHaveBeenCalledWith(command);
});


it.each(["1.0.6","1.0.7"])("updates independently versioned SafeJS %s alongside SafeFS", async version => {
  memoryFs.mkdirSync("/repo/packages/safe-js",{recursive:true});
  write("/repo/packages/safe-js/package.json",{name:"@poe-code/safe-js",private:true,version:"1.0.6"});
  const source=read("/repo/packages/safe-bash/package.json");
  source.devDependencies={"@poe-code/safe-js":"npm:@poe-platform/safe-js@1.0.6"};
  write("/repo/packages/safe-bash/package.json",source);
  await updatePublishedPackages("/repo",async(name,registry)=>name.endsWith("safe-js")?{name,version,dist:{tarball:"https://registry.npmjs.org/@poe-platform/safe-js/-/safe-js-"+version+".tgz"}}:metadata(name,registry),vi.fn());
  expect(read("/repo/packages/safe-bash/package.json").devDependencies["@poe-code/safe-js"]).toBe("https://registry.npmjs.org/@poe-platform/safe-js/-/safe-js-"+version+".tgz");
  expect(read("/repo/packages/safe-bash/package.json").dependencies["@poe-code/safe-fs"]).toBe("https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.7.tgz");
});

it("routes a public package's exact transitive pin to npm without advancing its version", async () => {
  memoryFs.mkdirSync("/repo/packages/safe-js", { recursive: true });
  write("/repo/packages/safe-js/package.json", { name: "@poe-code/safe-js", private: true });
  const file = "/repo/packages/safe-bash/package.json";
  const source = read(file);
  source.devDependencies = { "@poe-code/safe-js": "npm:@poe-platform/safe-js@1.0.6" };
  source.overrides = { "@poe-code/safe-js": { unrelated: "2.0.0" }, other: "3.0.0" };
  write(file, source);
  await updatePublishedPackages("/repo", async (name, registry) => ({
    ...await metadata(name, registry),
    ...(name.endsWith("safe-js") ? {
      version: "1.0.8",
      dist: { tarball: "https://registry.npmjs.org/@poe-platform/safe-js/-/safe-js-1.0.8.tgz" },
      dependencies: { "@poe-platform/safe-fs": "1.0.1", external: "2.0.0" }
    } : {})
  }), vi.fn());
  const updated = read(file);
  expect(updated.overrides).toEqual({
    "@poe-code/safe-js": {
      "@poe-platform/safe-fs@1.0.1": "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.1.tgz",
      unrelated: "2.0.0"
    },
    other: "3.0.0"
  });
  expect(updated.dependencies["@poe-code/safe-fs"]).toContain("safe-fs-1.0.7.tgz");
});

it.each([false, true])("rejects mismatched Safe releases before editing, command depends on Bash: %s", async dependsOnBash => {
  const command="/repo/packages/safe-bash-command-example";
  if (dependsOnBash) {
    memoryFs.mkdirSync(command,{recursive:true});
    write(command+"/package.json",{name:"safe-bash-command-example",private:true,version:"0.0.1",dependencies:{"@poe-platform/safe-bash":"npm:@poe-platform/safe-bash@1.0.6"}});
  }
  const before=vol.toJSON();const refresh=vi.fn();
  await expect(updatePublishedPackages("/repo",async(name,registry)=>name.endsWith("safe-bash")?{name,version:"1.0.6"}:metadata(name,registry),refresh)).rejects.toThrow("matching versions");
  expect(vol.toJSON()).toEqual(before);expect(refresh).not.toHaveBeenCalled();
});

it("updates one private dependency without querying or changing unrelated public releases", async () => {
  const file = "/repo/packages/safe-bash/package.json";
  const before = read(file);
  write("/repo/packages/safe-bash/package-lock.json", {});
  const refresh = vi.fn();
  metadata.mockClear();
  await updatePublishedPackages("/repo", metadata, refresh, "engine");
  expect(metadata.mock.calls).toEqual([["@poe-platform/engine", "https://npm.pkg.github.com/"]]);
  expect(read(file).dependencies).toEqual({ ...before.dependencies, engine: "npm:@poe-platform/engine@0.0.2" });
  expect(read(file).poeCode.integration.privateWorkspaces.engine.version).toBe("0.0.2");
  expect(refresh).toHaveBeenCalledExactlyOnceWith("/repo/packages/safe-bash");
});

it("rejects an unknown selected dependency before querying or editing", async () => {
  const before = vol.toJSON();
  metadata.mockClear();
  await expect(updatePublishedPackages("/repo", metadata, vi.fn(), "missing")).rejects.toThrow("Unknown");
  expect(metadata).not.toHaveBeenCalled();
  expect(vol.toJSON()).toEqual(before);
});

it.each(["engine", "@poe-code/engine", "@poe-platform/engine"])("updates a scoped engine installed by its directory alias, selected as %s", async selected => {
  const manifest = { name: "@poe-code/engine", private: true, version: "0.0.1" };
  write("/repo/packages/engine/package.json", manifest);
  const file = "/repo/packages/safe-bash/package.json", before = read(file);
  metadata.mockClear();
  await updatePublishedPackages("/repo", metadata, vi.fn(), selected);
  expect(metadata.mock.calls).toEqual([["@poe-platform/engine", "https://npm.pkg.github.com/"]]);
  expect(read(file).dependencies).toEqual({ ...before.dependencies, engine: "npm:@poe-platform/engine@0.0.2" });
  expect(read(file).poeCode.integration.privateWorkspaces.engine.version).toBe("0.0.2");
  expect(read("/repo/packages/engine/package.json")).toEqual(manifest);
});
