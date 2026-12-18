import { FsError, BytePath, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FuseDirectoryHandle, type FuseStat, type FuseRevision, type FsOptions } from "@poe-code/safe-fs/core";
import { accessRemoteMcpResources, callRemoteMcpTool, compileToolArguments, preflightRemoteMcpServers, snapshotRemoteMcpServer } from "safe-bash-command-mcp";
import { parseDocument } from "yaml";
import { discover, type CatalogKind, type FileData, type McpFileSystemOptions, type McpFsServer, type McpfsLimits, type ResourceReadResult } from "./catalog.js";
import { jsonBytes } from "./json-bytes.js";
import { resourceBytes } from "./resource-bytes.js";
import { templatePaths, templateMatches, templateUri, type TemplatePath } from "./templates.js";
import { bounded, component, decoder, digest, encoder } from "./paths.js";

interface Node {
  readonly ino: FuseInode;
  readonly id: bigint;
  children?: Map<string, Node>;
  data?: FileData;
  script?: Uint8Array;
  search?: McpFsServer | "all";
  server?: McpFsServer;
  load?: (signal: AbortSignal) => Promise<void>;
  resource?: { server: McpFsServer; parts: string[]; templates: readonly TemplatePath[] };
  origin?: Node;
  path: string;
  refs: number;
  opens: number;
  links: number;
  size: number;
  modified: bigint;
  hash?: string;
  revision?: FuseRevision;
}
interface Handle { node: Node; bytes: Uint8Array; modified: bigint; revision: FuseRevision; pending: Set<Promise<unknown>>; closed: boolean }
interface Directory { node: Node; entries: Array<[string, Node]> }
interface Loading { controller: AbortController; waiters: number; promise: Promise<void>; done: boolean }

function limit(value: number | undefined, fallback: number): number {
  const number = value ?? fallback;
  if (number !== Infinity && (!Number.isSafeInteger(number) || number < 0)) throw new RangeError("MCP filesystem limits must be nonnegative safe integers or Infinity");
  return number;
}
function fail(code: ConstructorParameters<typeof FsError>[0], message?: string): never { throw new FsError(code, { message }); }
function stringify(value: unknown, maxBytes: number): string {
  if (maxBytes !== Infinity) jsonBytes(value, size => { if (size > maxBytes) fail("EFBIG"); });
  return JSON.stringify(value);
}
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function sameFrontmatter(actual: unknown, expected: unknown): boolean {
  const pairs: Array<[unknown, unknown]> = [[actual, expected]];
  while (pairs.length) {
    const [left, right] = pairs.pop()!;
    if (left === right) continue;
    if (left === null || right === null || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
    if (!Array.isArray(left) && Object.getPrototypeOf(left) !== Object.prototype && Object.getPrototypeOf(left) !== null) return false;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(right, key)) return false;
      pairs.push([(left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]]);
    }
  }
  return true;
}
async function wait<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const canceled = new Promise<never>((_, reject) => { abort = () => reject(signal.reason); signal.addEventListener("abort", abort, { once: true }); });
  try { return await Promise.race([promise, canceled]); } finally { signal.removeEventListener("abort", abort); }
}

/** Offline construction. Discovery and resource retrieval happen only on access. */
export function createMcpFileSystem(options: McpFileSystemOptions): FuseFileSystem {
  const limits = Object.fromEntries(Object.entries({ maxCatalogBytes: 64 * 1024 * 1024, maxNodes: 262_144, maxPages: 10_000,
    maxInputBytes: 8 * 1024 * 1024, maxOutputBytes: 16 * 1024 * 1024, maxResourceBytes: 16 * 1024 * 1024,
    maxCacheBytes: 16 * 1024 * 1024, maxCacheEntries: 256, maxOpenFiles: 1024, maxOpenBytes: 64 * 1024 * 1024, maxConcurrentRequests: 8
  }).map(([key, fallback]) => [key, limit(options.limits?.[key as keyof McpfsLimits], fallback)])) as Required<McpfsLimits>;
  const settings = { ...options, maxResponseBytes: options.maxResponseBytes ?? 16 * 1024 * 1024, requestTimeoutMs: options.requestTimeoutMs ?? 5000 };
  preflightRemoteMcpServers(options.servers, settings);
  const servers = options.servers.map(server => ({ ...snapshotRemoteMcpServer(server),
    ...(server.resources === undefined ? {} : { resources: [...server.resources] }) }));
  const labels = new Set<string>();
  for (const server of servers) {
    const label = component(server.name);
    if (labels.has(label)) throw new TypeError("Duplicate MCP server name");
    labels.add(label);
  }
  const nodes = new WeakMap<FuseInode, Node>();
  let serial = 0n, count = 0, catalogUsed = 0, cacheUsed = 0, openUsed = 0;
  let closed = false, destruction: Promise<void> | undefined, lifetime: AbortController | undefined;
  const pending = new Set<Promise<unknown>>();
  const handles = new Map<FuseFileHandle, Handle>();
  const directories = new Map<FuseDirectoryHandle, Directory>();
  const directorySnapshots = new Map<Node, Directory["entries"]>();
  const cache = new Map<FileData, { bytes: Uint8Array; modified: bigint; revision: FuseRevision; expires: number }>();
  const epochs = new Map<McpFsServer, number>();
  const loads = new Map<string, Loading>();
  const loaded = new Set<string>();
  const metadata = new Map<McpFsServer, object>();
  const named = new Map<McpFsServer, Map<string, Node>>();
  const namespaces = ["tools", "resources", "skills"];
  let requests = 0;
  const remote = async <T>(action: () => Promise<T>): Promise<T> => {
    if (requests >= limits.maxConcurrentRequests) fail("EAGAIN", "MCP concurrent request limit exceeded");
    requests++;
    try { return await action(); } finally { requests--; }
  };
  const reserveCatalog = (size: number) => {
    if (catalogUsed + size > limits.maxCatalogBytes) fail("ENOSPC", "MCP catalog byte limit exceeded");
    catalogUsed += size;
  };
  const chargeCatalog = (value: unknown): number => {
    const size = jsonBytes(value, bytes => {
      if (catalogUsed + bytes > limits.maxCatalogBytes) fail("ENOSPC", "MCP catalog byte limit exceeded");
    });
    catalogUsed += size;
    return size;
  };
  const make = (path: string, directory = true): Node => {
    if (count >= limits.maxNodes) fail("ENOSPC", "MCP catalog node limit exceeded");
    reserveCatalog(encoder.encode(path).length); count++;
    const node: Node = { ino: Object.freeze({}) as FuseInode, id: ++serial, path, refs: 0, opens: 0, links: 1, size: 0, modified: 0n,
      ...(directory ? { children: new Map() } : {}) };
    nodes.set(node.ino, node); return node;
  };
  const root = make("/");
  const stat = (node: Node, snapshot?: Pick<Handle, "bytes" | "modified" | "revision">): FuseStat => ({ type: node.children ? "directory" : "file",
    size: BigInt(snapshot?.bytes.length ?? node.size), mode: node.children ? 0o40555 : node.script ? 0o100555 : 0o100444,
    nlink: BigInt(node.links), uid: 0, gid: 0, ino: node.id, atimeNs: 0n, ctimeNs: 0n, mtimeNs: snapshot?.modified ?? node.modified,
    revision: snapshot?.revision ?? node.revision, permissions: true, filesystemType: "mcpfs" });
  const inode = (ino: FuseInode): Node => {
    const node = nodes.get(ino);
    if (!node || node !== root && node.refs === 0 && node.opens === 0) fail("EBADF");
    return node;
  };
  const handle = (ino: FuseInode, fh: FuseFileHandle): Handle => {
    const held = handles.get(fh);
    if (!held || held.closed || held.node.ino !== ino) fail("EBADF");
    return held;
  };
  const run = <T>(controls: FsOptions | undefined, action: (signal: AbortSignal) => T | Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(new FsError("EBADF"));
    const signal = AbortSignal.any([ (lifetime ??= new AbortController()).signal, ...[settings.signal, controls?.signal].filter((signal): signal is AbortSignal => signal !== undefined) ]);
    const work = Promise.resolve().then(() => { signal.throwIfAborted(); return action(signal); });
    pending.add(work); void work.then(() => pending.delete(work), () => pending.delete(work)); return work;
  };
  const network = (signal: AbortSignal) => ({ ...settings, signal: settings.requestTimeoutMs === Infinity ? signal : AbortSignal.any([signal, AbortSignal.timeout(settings.requestTimeoutMs)]) });
  const clearCache = (server: McpFsServer) => {
    epochs.set(server, (epochs.get(server) ?? 0) + 1);
    for (const [file, stored] of cache) if (file.server === server) { cacheUsed -= stored.bytes.length; cache.delete(file); }
  };
  const script = (node: Node, help: string) => {
    // Server text is literal comment data, never executable shell syntax.
    const bytes = encoder.encode(`#!/bin/mcpfs\n${help.split("\n").map(line => `# ${line}`).join("\n")}\n`);
    reserveCatalog(bytes.length); node.script = bytes; node.size = bytes.length; node.revision = {} as FuseRevision;
  };
  const tree = (catalog: Awaited<ReturnType<typeof discover>>, base: string, server: McpFsServer): Map<string, Node> => {
    const top = make(base);
    const files = new Map<FileData, Node>();
    const templates = templatePaths(catalog.templates ?? []);
    if (templates.length) chargeCatalog(templates.map(template => template.parts));
    for (const { path, data } of catalog.entries) {
      let parent = top;
      for (const name of path) {
        let child = parent.children!.get(name);
        if (!child) { child = make(`${parent.path}/${name}`); parent.children!.set(name, child); }
        parent = child;
      }
      if (parent.data && parent.data !== data) throw new Error("Conflicting MCP catalog paths");
      parent.data = data;
    }
    for (const template of templates) {
      let parent = top;
      for (const part of ["resources", ...template.parts]) {
        if (typeof part !== "string") break;
        let child = parent.children!.get(part);
        if (!child) { child = make(`${parent.path}/${part}`); parent.children!.set(part, child); }
        parent = child;
      }
    }
    const finalize = (node: Node, path: string[] = []): Node => {
      const parts = path.slice(1);
      if (path[0] === "resources") {
        const matching = templates.filter(template => templateMatches(template, parts));
        if (matching.some(template => template.parts.length > parts.length)) node.resource = { server, parts, templates };
        const complete = matching.find(template => template.parts.length === parts.length);
        if (!node.data && complete) {
          const uri = templateUri(complete, parts);
          const data = { uri, name: uri, description: complete.template.description, mimeType: complete.template.mimeType };
          chargeCatalog(data); node.data = { server, ...data };
        }
      }
      for (const [name, child] of node.children!) node.children!.set(name, finalize(child, [...path, name]));
      if (!node.data) return node;
      if (node.children!.size || node.resource) {
        const value = make(`${node.path}/~value`); value.data = node.data;
        node.children!.set("~value", finalize(value)); return node;
      }
      const alias = files.get(node.data);
      // Each catalog path also appears in its global namespace, even before
      // that lazy directory is materialized.
      if (alias) { alias.links += 2; return alias; }
      node.links = 2;
      files.set(node.data, node); node.children = undefined;
      node.size = node.data.size ?? 0;
      if (node.data.tool) script(node, `${node.data.tool.name}\n${node.data.tool.description ?? ""}\nInput schema: ${JSON.stringify(node.data.tool.inputSchema)}\n${node.data.tool.outputSchema ? `Output schema: ${JSON.stringify(node.data.tool.outputSchema)}` : ""}`);
      return node;
    };
    return finalize(top).children!;
  };
  const ensure = async (server: McpFsServer, kind: CatalogKind, signal: AbortSignal): Promise<void> => {
    const key = `${server.name}/${kind}`;
    if (loaded.has(key)) return;
    let task = loads.get(key);
    if (!task) {
      const controller = new AbortController();
      task = { controller, waiters: 0, done: false, promise: Promise.resolve() };
      const selected = task;
      const work = run({ signal: controller.signal }, async shared => {
        let reserved = 0;
        const charge = (value: unknown) => {
          reserved += chargeCatalog(value);
        };
        try {
          const discovery = () => discover(server, kind, network(shared), charge, Math.min(limits.maxPages, settings.maxPages ?? Infinity));
          const catalog = await (kind === "tools" && server.tools !== undefined ? discovery() : remote(discovery));
          shared.throwIfAborted();
          const before = count, bytesBefore = catalogUsed;
          let children: Map<string, Node>;
          try {
            children = tree(catalog, `/${serverDirectory(server)}`, server);
          } catch (error) { count = before; catalogUsed = bytesBefore; throw error; }
          reserved += catalogUsed - bytesBefore;
          for (const namespace of kind === "tools" ? ["tools"] : ["resources", "skills"]) {
            const node = named.get(server)!.get(namespace)!;
            node.children = children.get(namespace)?.children ?? new Map();
            node.resource = children.get(namespace)?.resource;
          }
          metadata.set(server, { ...metadata.get(server), ...catalog.metadata }); loaded.add(key);
        } catch (cause) {
          catalogUsed -= reserved; shared.throwIfAborted();
          if (cause instanceof FsError) throw cause;
          throw new FsError("EIO", { message: `MCP catalog discovery failed for ${server.name}`, cause });
        }
      });
      selected.promise = work.finally(() => { selected.done = true; if (loads.get(key) === selected) loads.delete(key); });
      void selected.promise.catch(() => {}); loads.set(key, selected);
    }
    task.waiters++;
    try { await wait(task.promise, signal); }
    finally { if (--task.waiters === 0 && !task.done) { loads.delete(key); task.controller.abort(); } }
  };
  function serverDirectory(server: McpFsServer): string { return namespaces.includes(server.name) || server.name === "search" ? `~server-${server.name}` : component(server.name); }
  const merge = (origins: Array<{ server: McpFsServer; node: Node }>, path: string, namespace: string): Map<string, Node> => {
    const children = new Map<string, Array<{ server: McpFsServer; node: Node }>>();
    for (const origin of origins) for (const [name, node] of origin.node.children!) {
      const group = children.get(name) ?? []; group.push({ server: origin.server, node }); children.set(name, group);
    }
    const result = new Map<string, Node>();
    for (const [name, group] of children) {
      const conflict = group.length > 1 && group.some(({ node }) => !node.children || node.data || namespace === "skills" && node.children.has("SKILL.md"));
      if (conflict) for (const origin of group) {
        const qualified = bounded(`${component(origin.server.name)}:${name}`);
        if (!origin.node.children) result.set(qualified, origin.node);
        else { const node = make(`${path}/${qualified}`); node.children = merge([origin], node.path, namespace); result.set(qualified, node); }
      }
      else if (group.length === 1 && !group[0].node.children) result.set(name, group[0].node);
      else { const node = make(`${path}/${name}`); node.children = merge(group, node.path, namespace); if (namespace === "resources") node.origin = group[0].node; result.set(name, node); }
    }
    return result;
  };
  for (const server of servers) {
    const directory = make(`/${serverDirectory(server)}`); root.children!.set(serverDirectory(server), directory);
    directory.server = server;
    const map = new Map<string, Node>(); named.set(server, map);
    for (const namespace of namespaces) {
      const node = make(`${directory.path}/${namespace}`); directory.children!.set(namespace, node); map.set(namespace, node);
      node.load = signal => ensure(server, namespace === "tools" ? "tools" : "files", signal);
    }
    const search = make(`${directory.path}/search`, false); search.search = server; script(search, "Search this MCP server's tools, resources and skills"); directory.children!.set("search", search);
  }
  for (const namespace of namespaces) {
    const node = make(`/${namespace}`); root.children!.set(namespace, node);
    if (namespace !== "tools") {
      for (const server of servers) {
        const branch = make(`${node.path}/${component(server.name)}`);
        node.children!.set(component(server.name), branch);
        let ready = false;
        branch.load = async signal => {
          if (ready) return;
          await ensure(server, "files", signal);
          if (!ready) {
            const before = count, bytesBefore = catalogUsed;
            try { branch.children = merge([{ server, node: named.get(server)!.get(namespace)! }], branch.path, namespace); if (namespace === "resources") branch.origin = named.get(server)!.get(namespace)!; ready = true; }
            catch (error) { count = before; catalogUsed = bytesBefore; throw error; }
          }
        };
      }
      continue;
    }
    let ready = false;
    node.load = async signal => {
      if (ready) return;
      for (const server of servers) await ensure(server, namespace === "tools" ? "tools" : "files", signal);
      if (!ready) {
        const before = count, bytesBefore = catalogUsed;
        try { node.children = merge(servers.map(server => ({ server, node: named.get(server)!.get(namespace)! })), node.path, namespace); ready = true; }
        catch (error) { count = before; catalogUsed = bytesBefore; throw error; }
      }
    };
  }
  const search = make("/search", false); search.search = "all"; script(search, "Search mounted MCP tools, resources and skills"); root.children!.set("search", search);

  const materialize = (parent: Node, key: string): void => {
    if (parent.children!.has(key) || !parent.resource) return;
    const { server, templates } = parent.resource, parts = [...parent.resource.parts, key];
    const matching = templates.filter(template => templateMatches(template, parts));
    if (!matching.length) return;
    const before = count, bytesBefore = catalogUsed;
    try {
      const directory = matching.some(template => template.parts.length > parts.length);
      const child = make(`${parent.path}/${key}`, directory);
      if (directory) child.resource = { server, parts, templates };
      const complete = matching.find(template => template.parts.length === parts.length);
      if (complete) {
        const uri = templateUri(complete, parts);
        const data = { server, uri, name: uri, description: complete.template.description, mimeType: complete.template.mimeType };
        chargeCatalog({ uri, name: uri, description: data.description, mimeType: data.mimeType });
        const file = directory ? make(`${child.path}/~value`, false) : child;
        file.data = data; file.links = 2;
        if (directory) child.children!.set("~value", file);
      }
      parent.children!.set(key, child); directorySnapshots.delete(parent);
    } catch (error) { count = before; catalogUsed = bytesBefore; throw error; }
  };
  const refreshAlias = (node: Node): void => {
    if (!node.origin || node.children!.size === node.origin.children!.size) return;
    const additions = new Map<string, Node>(), before = count, bytesBefore = catalogUsed;
    try {
      for (const [name, child] of node.origin.children!) {
        if (node.children!.has(name)) continue;
        if (!child.children) additions.set(name, child);
        else { const alias = make(`${node.path}/${name}`); alias.origin = child; additions.set(name, alias); }
      }
    } catch (error) { count = before; catalogUsed = bytesBefore; throw error; }
    for (const [name, child] of additions) node.children!.set(name, child);
    if (additions.size) directorySnapshots.delete(node);
  };

  const readContent = async (node: Node, signal: AbortSignal, reserve: (size: number) => void): Promise<Pick<Handle, "bytes" | "modified" | "revision">> => {
    if (node.script) { reserve(node.script.length); return { bytes: node.script, modified: node.modified, revision: node.revision! }; }
    const data = node.data!;
    const cached = cache.get(data);
    if (cached && cached.expires > Date.now()) { reserve(cached.bytes.length); cache.delete(data); cache.set(data, cached); return cached; }
    if (cached) { cache.delete(data); cacheUsed -= cached.bytes.length; }
    const admit = (size: number) => {
      if (size > limits.maxResourceBytes) fail("EFBIG", "MCP resource byte limit exceeded");
      reserve(size);
    };
    // A digest-backed manifest fixes the size; ordinary resource metadata can be stale.
    if (data.digest && data.size !== undefined) admit(data.size);
    const epoch = epochs.get(data.server) ?? 0;
    let result: ResourceReadResult;
    try { result = await remote(() => accessRemoteMcpResources(data.server, { operation: "read", uri: data.uri! }, network(signal))) as ResourceReadResult; }
    catch (cause) { signal.throwIfAborted(); if (cause instanceof FsError) throw cause; throw new FsError("EIO", { message: "MCP resource read failed", cause }); }
    signal.throwIfAborted();
    admit(resourceBytes(result.contents, admit));
    let bytes: Uint8Array;
    if (result.contents.length === 1) {
      const content = result.contents[0];
      bytes = "text" in content ? encoder.encode(content.text) : Uint8Array.from(atob(content.blob), char => char.charCodeAt(0));
    } else bytes = encoder.encode(JSON.stringify(result.contents));
    if (data.digest && (bytes.length !== data.size || `sha256:${digest(bytes)}` !== data.digest)) fail("EIO", "MCP skill content does not match its manifest");
    if (data.frontmatter) {
      try {
        const source = decoder.decode(bytes), lines = source.split("\n");
        const end = lines.findIndex((line, index) => index > 0 && (line.trimEnd() === "---" || line.trimEnd() === "..."));
        if (lines[0]?.trimEnd() !== "---" || end < 1) fail("EIO", "MCP skill frontmatter is missing");
        const document = parseDocument(lines.slice(1, end).join("\n"));
        if (document.errors.length || !sameFrontmatter(document.toJS({ maxAliasCount: 100 }), data.frontmatter)) fail("EIO", "MCP skill frontmatter does not match its manifest");
      } catch (cause) {
        if (cause instanceof FsError) throw cause;
        throw new FsError("EIO", { message: "MCP skill frontmatter is invalid", cause });
      }
    }
    if (result.contents.length === 1 && result.contents[0].mimeType !== undefined) data.mimeType = result.contents[0].mimeType;
    const hash = digest(bytes);
    if (node.hash !== hash) { node.hash = hash; node.modified = BigInt(Date.now()) * 1_000_000n; node.revision = {} as FuseRevision; }
    node.size = bytes.length;
    const snapshot = { bytes, modified: node.modified, revision: node.revision! };
    const ttl = Math.min(30_000, result.ttlMs ?? 30_000);
    if (ttl > 0 && limits.maxCacheEntries > 0 && bytes.length <= limits.maxCacheBytes && epoch === (epochs.get(data.server) ?? 0)) {
      const previous = cache.get(data);
      if (previous) { cache.delete(data); cacheUsed -= previous.bytes.length; }
      while (cache.size && (cache.size >= limits.maxCacheEntries || cacheUsed + bytes.length > limits.maxCacheBytes)) {
        const first = cache.entries().next().value!; cache.delete(first[0]); cacheUsed -= first[1].bytes.length;
      }
      cache.set(data, { ...snapshot, expires: Date.now() + ttl }); cacheUsed += bytes.length;
    }
    return snapshot;
  };
  const attrs = (node: Node, maxBytes = Infinity): Record<string, string> => {
    const data = node.data;
    if (node.server) return { "user.mcp.server": node.server.name, "user.mcp.discovery": stringify(metadata.get(node.server) ?? { instructions: node.server.instructions }, maxBytes) };
    if (!data) return {};
    return Object.fromEntries(Object.entries({ "user.mcp.server": data.server.name, "user.mcp.name": data.name,
      "user.mcp.uri": data.uri, "user.mcp.description": data.description, "user.mcp.mime_type": data.mimeType,
      "user.mcp.input_schema": data.tool && stringify(data.tool.inputSchema, maxBytes), "user.mcp.output_schema": data.tool?.outputSchema && stringify(data.tool.outputSchema, maxBytes),
      "user.mcp.frontmatter": data.frontmatter && stringify(data.frontmatter, maxBytes), "user.mcp.digest": data.digest
    }).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  };
  const fs: FuseFileSystem = {
    root: root.ino,
    destroy() {
      if (destruction) return destruction;
      closed = true; lifetime?.abort(new FsError("EBADF"));
      destruction = Promise.allSettled([...pending]).then(() => { handles.clear(); directories.clear(); directorySnapshots.clear(); cache.clear(); root.children!.clear(); named.clear(); loads.clear(); loaded.clear(); metadata.clear(); epochs.clear(); });
      return destruction;
    },
    lookup: (ino, name, controls) => {
      // Own the component before run defers work, preserving admission error order.
      let key: string | undefined;
      try { key = decoder.decode(name); } catch { /* Invalid UTF-8 is a missing entry. */ }
      return run(controls, async signal => {
        const parent = inode(ino);
        if (!parent.children) fail("ENOTDIR");
        if (key === undefined) fail("ENOENT");
        if (!key || key === "." || key === ".." || key.includes("/") || key.includes("\0")) fail("EINVAL");
        await parent.load?.(signal); signal.throwIfAborted();
        materialize(parent.origin ?? parent, key); refreshAlias(parent);
        const child = parent.children.get(key); if (!child) fail("ENOENT"); child.refs++;
        return { ino: child.ino, attr: stat(child) };
      });
    },
    forget: (ino, count) => run(undefined, () => { const node = inode(ino); if (!Number.isSafeInteger(count) || count < 0 || count > node.refs) fail("EINVAL"); node.refs -= count; }),
    getattr: (ino, fh, controls) => run(controls, () => {
      const held = fh === undefined ? undefined : handle(ino, fh), node = held?.node ?? inode(ino);
      const attr = stat(node, held);
      if (controls?.expected !== undefined) {
        if (attr.revision === undefined) fail("ENOTSUP");
        if (controls.expected !== attr.revision) fail("EAGAIN");
      }
      return attr;
    }),
    getpath: (ino, controls) => run(controls, () => { const node = inode(ino); if (!node.children) fail("ENOTDIR"); return new BytePath(encoder.encode(node.path)); }),
    access: (ino, mask, controls) => run(controls, () => { const node = inode(ino); if (!Number.isInteger(mask) || mask < 0 || mask > 7) fail("EINVAL"); if (mask & 2) fail("EROFS"); if (mask & 1 && !node.children && !node.script) fail("EACCES"); }),
    open: (ino, controls) => run(controls, async signal => {
      const node = inode(ino);
      if (controls?.access && controls.access !== "read" || controls?.writeOperation) fail("EROFS");
      if (controls?.synchronization) fail("ENOTSUP");
      if (node.children) fail("EISDIR");
      if (handles.size + directories.size >= limits.maxOpenFiles) fail("EMFILE");
      let reserved = 0;
      const reserve = (size: number) => {
        if (openUsed - reserved + size > limits.maxOpenBytes) fail("ENOSPC", "MCP open snapshot byte limit exceeded");
        openUsed += size - reserved; reserved = size;
      };
      try {
        const { bytes, modified, revision } = await readContent(node, signal, reserve); signal.throwIfAborted();
        if (handles.size + directories.size >= limits.maxOpenFiles) fail("EMFILE");
        const fh = Object.freeze({}) as FuseFileHandle; node.opens++;
        handles.set(fh, { node, bytes, modified, revision, pending: new Set(), closed: false });
        reserved = 0; // The handle owns the reservation until release.
        return fh;
      } finally { openUsed -= reserved; }
    }),
    fileInfo: (ino, fh, controls) => run(controls, () => { handle(ino, fh); return { seekable: true, wholeFile: true }; }),
    seekEnd: (ino, fh, controls) => run(controls, () => BigInt(handle(ino, fh).bytes.length)),
    read: (ino, fh, offset, size, controls) => run(controls, () => {
      const held = handle(ino, fh);
      if (offset < 0n || offset > 0x7fffffffffffffffn || !Number.isSafeInteger(size) || size < 0) fail("EINVAL");
      return offset >= BigInt(held.bytes.length) ? new Uint8Array() : held.bytes.slice(Number(offset), Number(offset) + size);
    }),
    release: (ino, fh) => run(undefined, () => {
      const held = handle(ino, fh); held.closed = true;
      // A borrower may await release itself. Transfer cleanup to the filesystem.
      const cleanup = Promise.allSettled([...held.pending]).then(() => {
        handles.delete(fh); held.node.opens--; openUsed -= held.bytes.length;
      });
      pending.add(cleanup); void cleanup.then(() => pending.delete(cleanup));
    }),
    readlink: (_ino, controls) => run(controls, () => fail("EINVAL")),
    opendir: (ino, controls) => run(controls, async signal => {
      const node = inode(ino); if (!node.children) fail("ENOTDIR"); await node.load?.(signal); signal.throwIfAborted();
      refreshAlias(node);
      if (directories.size + handles.size >= limits.maxOpenFiles) fail("EMFILE");
      let entries = directorySnapshots.get(node);
      if (!entries) {
        entries = [...node.children].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
        directorySnapshots.set(node, entries);
      }
      const dh = Object.freeze({}) as FuseDirectoryHandle;
      directories.set(dh, { node, entries }); node.opens++; return dh;
    }),
    readdir: (ino, dh, offset, maxEntries, controls) => run(controls, () => {
      const held = directories.get(dh); if (!held || held.node.ino !== ino) fail("EBADF");
      if (offset < 0n || offset > BigInt(held.entries.length) || !Number.isSafeInteger(maxEntries) || maxEntries < 0) fail("EINVAL");
      const start = Number(offset), selected = held.entries.slice(start, start + maxEntries);
      return { entries: selected.map(([name, node], index) => ({ name: encoder.encode(name), type: node.children ? "directory" as const : "file" as const, nextOffset: BigInt(start + index + 1) })), eof: maxEntries > 0 && start + selected.length >= held.entries.length };
    }),
    releasedir: (ino, dh) => run(undefined, () => { const held = directories.get(dh); if (!held || held.node.ino !== ino) fail("EBADF"); directories.delete(dh); held.node.opens--; }),
    getxattr: (ino, name, controls) => run(controls, () => { const values = attrs(inode(ino)); if (!Object.hasOwn(values, name)) return undefined; const bytes = encoder.encode(values[name]); if (bytes.length > 65536) fail("EFBIG"); return bytes; }),
    listxattr: (ino, controls) => run(controls, () => Object.keys(attrs(inode(ino)))),
    ioctl: (ino, fh, operation, input, controls) => run(controls, async signal => {
      const held = handle(ino, fh), node = held.node;
      if (input.length > limits.maxInputBytes) fail("EFBIG");
      const execute = async (): Promise<Uint8Array> => {
        if (operation === "mcpfs/inspect") return encoder.encode(stringify({ ...attrs(node, limits.maxOutputBytes), ...(node.data?.tool ? { tool: node.data.tool } : {}), ...(node.search ? { search: true } : {}) }, limits.maxOutputBytes));
        let source: string, params: unknown;
        try { source = decoder.decode(input); params = JSON.parse(source); }
        catch { fail("EINVAL"); }
        if (!object(params)) fail("EINVAL");
        if (operation === "mcpfs/call" && node.data?.tool) {
          const data = node.data;
          const parser = compileToolArguments(data.tool!);
          // Input bytes were checked above; the synthetic flag is not tool input.
          try { parser.parse(["--raw", source]); }
          catch { fail("EINVAL"); }
          try { return encoder.encode(stringify(await remote(() => callRemoteMcpTool(data.server, { name: data.tool!.name, arguments: params }, { ...network(signal), maxInputBytes: limits.maxInputBytes })), limits.maxOutputBytes)); }
          catch (cause) { signal.throwIfAborted(); if (cause instanceof FsError) throw cause; throw new FsError("EIO", { message: "MCP tool call failed", cause }); }
          finally { clearCache(data.server); }
        }
        if (operation === "mcpfs/search" && node.search) {
          if (typeof params.query !== "string" || !Array.isArray(params.kinds) || !params.kinds.every(kind => namespaces.includes(kind))) fail("EINVAL");
          const matches: string[] = [], query = params.query.toLowerCase();
          let outputBytes = 0;
          for (const namespace of new Set(params.kinds as string[])) {
            const directory = node.search === "all" ? root.children!.get(namespace)! : named.get(node.search)!.get(namespace)!;
            await directory.load?.(signal);
            if (node.search === "all" && namespace !== "tools") for (const branch of directory.children!.values()) await branch.load?.(signal);
            const walk = (node: Node, prefix: string) => {
              refreshAlias(node);
              for (const [name, child] of node.children!) {
                const path = `${prefix}/${name}`;
                if (child.children) walk(child, path);
                else if (child.data && (namespace !== "skills" || child.data.uri?.endsWith("/SKILL.md")) && `${child.data.name}\n${child.data.description ?? ""}`.toLowerCase().includes(query)) {
                  outputBytes += encoder.encode(path).length + 1;
                  if (outputBytes > limits.maxOutputBytes) fail("EFBIG");
                  matches.push(path);
                }
              }
            };
            walk(directory, namespace);
          }
          return encoder.encode(matches.sort().map(path => path + "\n").join(""));
        }
        fail("ENOTSUP");
      };
      const work = execute(); held.pending.add(work);
      try { const output = await work; if (output.length > limits.maxOutputBytes) fail("EFBIG"); return output; }
      finally { held.pending.delete(work); }
    }),
    sameInode: (ino, other, controls) => run(controls, () => inode(ino) === inode(other)),
  };
  return fs;
}
