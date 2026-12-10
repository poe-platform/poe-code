import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { FsError, readFuseDirectory, readFuseFile, writeFuseFile, removeFusePath, statFusePath, setattrFusePath, resolveFusePath, type FuseStat, type FuseFileSystem, type FsOptions } from "@poe-platform/safe-bash";
import { resolveFuseIdentity } from "@poe-platform/safe-fs/core";

const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const timestampNamespace = "urn:virtual-bash:metadata";
const stamp = (stat: FuseStat) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;

function xmlText(value: string): string {
  return value.replace(/&([^;]*);|&/gu, (_match, entity: string | undefined) => {
    const predefined: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
    if (entity && Object.hasOwn(predefined, entity)) return predefined[entity]!;
    if (!entity || !/^#(?:[0-9]+|x[0-9a-fA-F]+)$/u.test(entity)) throw new Error("invalid XML entity");
    const point = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    if (![9, 10, 13].includes(point) && !(point >= 32 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) && point !== 0xfffe && point !== 0xffff)) throw new Error("invalid XML character");
    return String.fromCodePoint(point);
  });
}

function timestampUpdate(input: string): { text: string; value: unknown } {
  let remaining = input.trim().replace(/^<\?xml\s+[^?]*\?>\s*/u, "");
  const namespaces = new Map<string, string>();
  const names: string[] = [];
  for (const [namespace, localName] of [["DAV:", "propertyupdate"], ["DAV:", "set"], ["DAV:", "prop"], [timestampNamespace, "timestamps"]]) {
    const tag = /^<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)(?=\s|>)([^<>]*?)>/u.exec(remaining);
    if (!tag) throw new Error("unsupported property update shape");
    let attributes = tag[2]!;
    const declared = new Set<string>();
    while (attributes.trim()) {
      const attribute = /^\s+(xmlns(?::[A-Za-z_][\w.-]*)?)\s*=\s*(?:"([^"]*)"|'([^']*)')/u.exec(attributes);
      if (!attribute || declared.has(attribute[1]!)) throw new Error("invalid namespace declaration");
      declared.add(attribute[1]!);
      const prefix = attribute[1] === "xmlns" ? "" : attribute[1]!.slice(6);
      const uri = xmlText(attribute[2] ?? attribute[3]!);
      if (prefix === "xmlns" || prefix === "xml" || prefix && !uri) throw new Error("unsupported namespace binding");
      namespaces.set(prefix, uri);
      attributes = attributes.slice(attribute[0].length);
    }
    const parts = tag[1]!.split(":");
    if (parts.at(-1) !== localName || namespaces.get(parts.length === 2 ? parts[0]! : "") !== namespace) throw new Error("wrong property namespace or name");
    names.push(tag[1]!);
    remaining = remaining.slice(tag[0].length);
    if (localName !== "timestamps") remaining = remaining.trimStart();
  }
  const closing = remaining.indexOf("<");
  if (closing < 0) throw new Error("missing closing property tag");
  const text = xmlText(remaining.slice(0, closing));
  remaining = remaining.slice(closing);
  for (const name of names.reverse()) {
    const end = /^<\/([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\s*>/u.exec(remaining);
    if (!end || end[1] !== name) throw new Error("mismatched or multiple property updates");
    remaining = remaining.slice(end[0].length).trimStart();
  }
  if (remaining) throw new Error("extra property update content");
  return { text, value: JSON.parse(text) };
}

export async function withBackingDav(backing: FuseFileSystem, operation: (baseUrl: string, requests: string[], resolveBacking: (resource: object | string, options: FsOptions) => ReturnType<typeof resolveFuseIdentity>) => Promise<void>): Promise<void> {
  const requests: string[] = [];
  const resources = new Map<object, Map<object | string, string>>();
  const versions = new Map<string, { stamp: string; version: number }>();
  const timestamps = new Map<string, string>();
  const retained = new Map<string, Awaited<ReturnType<typeof resolveFusePath>>>();
  let nextVersion = 0;
  const identifier = async (path: string) => {
    const entry = await resolveFusePath(backing, path);
    let transferred = false;
    try {
      const identity = await resolveFuseIdentity(backing, entry.ino, {});
      if (!identity) throw new FsError("ENOTSUP");
      let scope = resources.get(identity.domain);
      if (!scope) { scope = new Map(); resources.set(identity.domain, scope); }
      let value = scope.get(identity.node);
      if (!value) {
        value = `urn:uuid:${randomUUID()}`; scope.set(identity.node, value);
        retained.set(value, entry); transferred = true;
      }
      return value;
    } finally { if (!transferred) await entry.forget(); }
  };
  const etag = (path: string, stat: FuseStat) => {
    const currentStamp = stamp(stat);
    let version = versions.get(path);
    if (!version || version.stamp !== currentStamp) {
      version = { stamp: currentStamp, version: nextVersion++ };
      versions.set(path, version);
      timestamps.delete(path);
    }
    return `"fixture-${version.version}"`;
  };
  const server = createServer(async (request, response) => {
    const method = request.method ?? "GET";
    requests.push(method);
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (!url.pathname.startsWith("/dav/")) { response.writeHead(404); response.end(); return; }
      const requestedPath = decodeURIComponent(url.pathname.slice(4));
      const path = requestedPath.replace(/\/+$/u, "") || "/";
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 1024 * 1024) { response.writeHead(413); response.end(); return; }
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      let stat: FuseStat | undefined;
      try { stat = await statFusePath(backing, requestedPath); }
      catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error; }
      const validator = stat && etag(path, stat);
      if (request.headers["if-match"] && request.headers["if-match"] !== validator) { response.writeHead(412); response.end(); return; }
      if (request.headers["if-none-match"] === "*" && stat) { response.writeHead(412); response.end(); return; }
      if (method === "PROPFIND") {
        if (!stat) { response.writeHead(404); response.end(); return; }
        const paths = [path];
        if (request.headers.depth === "1" && stat.type === "directory") {
          for (const entry of await readFuseDirectory(backing, path)) paths.push(`${path === "/" ? "" : path}/${new TextDecoder().decode(entry.name)}`);
        }
        const entries: string[] = [];
        for (const entryPath of paths) {
          const entry = await statFusePath(backing, entryPath);
          const href = `/dav${entryPath.split("/").map(encodeURIComponent).join("/")}`;
          entries.push(`<d:response><d:href>${xml(href)}</d:href><d:propstat><d:prop>`
            + `<d:resourcetype>${entry.type === "directory" ? "<d:collection/>" : ""}</d:resourcetype>`
            + `<d:getcontentlength>${entry.size}</d:getcontentlength><d:getetag>${xml(etag(entryPath, entry))}</d:getetag>`
            + `<d:getlastmodified>${new Date(Number(entry.mtimeNs! / 1_000_000n)).toUTCString()}</d:getlastmodified>`
            + (timestamps.has(entryPath) ? `<v:timestamps xmlns:v="${timestampNamespace}">${xml(timestamps.get(entryPath)!)}</v:timestamps>` : "")
            + (body.toString().includes("resource-id") ? `<d:resource-id><d:href>${await identifier(entryPath)}</d:href></d:resource-id>` : "")
            + `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
        }
        const content = Buffer.from(`<d:multistatus xmlns:d="DAV:">${entries.join("")}</d:multistatus>`);
        response.writeHead(207, { "Content-Type": "application/xml", "Content-Length": content.length });
        response.end(content);
      } else if (method === "GET") {
        if (!stat) { response.writeHead(404); response.end(); return; }
        const content = await readFuseFile(backing, path);
        response.writeHead(200, { ETag: validator!, "Content-Length": content.byteLength });
        response.end(content);
      } else if (method === "PUT") {
        await writeFuseFile(backing, requestedPath, new Uint8Array(body));
        versions.delete(path);
        timestamps.delete(path);
        response.writeHead(stat ? 204 : 201, { ETag: etag(path, await statFusePath(backing, requestedPath)) }); response.end();
      } else if (method === "DELETE") {
        await removeFusePath(backing, requestedPath);
        versions.delete(path);
        timestamps.delete(path);
        response.writeHead(204); response.end();
      } else if (method === "PROPPATCH") {
        if (!stat) { response.writeHead(404); response.end(); return; }
        let update: ReturnType<typeof timestampUpdate>;
        try { update = timestampUpdate(body.toString()); }
        catch { response.writeHead(400); response.end(); return; }
        const value = update.value;
        if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1
          || !("type" in value) || value.type !== stat.type || !("etag" in value) || typeof value.etag !== "string"
          || !("atimeMs" in value) || typeof value.atimeMs !== "number" || !Number.isFinite(value.atimeMs) || Math.abs(value.atimeMs) > 8.64e15
          || !("mtimeMs" in value) || typeof value.mtimeMs !== "number" || !Number.isFinite(value.mtimeMs) || Math.abs(value.mtimeMs) > 8.64e15) {
          response.writeHead(400); response.end(); return;
        }
        if (value.etag !== validator) { response.writeHead(412); response.end(); return; }
        if (!backing.setattr) { response.writeHead(501); response.end(); return; }
        const version = versions.get(path)!;
        await setattrFusePath(backing, path, { atimeNs: BigInt(Math.round(value.atimeMs * 1_000_000)), mtimeNs: BigInt(Math.round(value.mtimeMs * 1_000_000)) });
        const updated = await statFusePath(backing, path);
        if (updated.type !== stat.type || updated.dev !== stat.dev || updated.ino !== stat.ino || updated.size !== stat.size
          || updated.atimeNs !== BigInt(Math.round(value.atimeMs * 1_000_000)) || updated.mtimeNs !== BigInt(Math.round(value.mtimeMs * 1_000_000))) {
          response.writeHead(409); response.end(); return;
        }
        versions.set(path, { stamp: stamp(updated), version: version.version });
        timestamps.set(path, update.text);
        const content = Buffer.from(`<d:multistatus xmlns:d="DAV:"><d:response><d:href>${xml(`/dav${path}`)}</d:href>`
          + `<d:propstat><d:prop><v:timestamps xmlns:v="urn:virtual-bash:metadata"/></d:prop>`
          + `<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
        response.writeHead(207, { "Content-Type": "application/xml", "Content-Length": content.length }); response.end(content);
      } else { response.writeHead(501); response.end(); }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      response.writeHead(code === "ENOENT" ? 404 : code === "EACCES" ? 403 : 500);
      response.end();
    }
  });
  server.requestTimeout = 3000;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing loopback address");
    await operation(`http://127.0.0.1:${address.port}/dav/`, requests, async (resource, options) => {
      options.signal?.throwIfAborted();
      const entry = typeof resource === "string" ? retained.get(resource) : undefined;
      return entry ? resolveFuseIdentity(backing, entry.ino, options) : undefined;
    });
  } finally {
    server.closeAllConnections();
    try { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
    finally { await Promise.all([...retained.values()].map(entry => entry.forget())); }
  }
}
