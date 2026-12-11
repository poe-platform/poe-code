import { collectBytes, writeBytes } from "safe-bash-contracts";
import { mkdirFusePath, readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "safe-bash-contracts/filesystem";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { isFsError, resolvePath } from "@poe-code/safe-fs/core";
import { DEFAULT_ARCHIVE_LIMITS, invocationLimits } from "safe-bash-io-engine/commands/archive/internal";
import { compilePattern } from "safe-bash-io-engine/shell/pattern";
import { decodeZipEntry, readZipArchive } from "safe-bash-zip-engine/zip-format";
import { getBoolFlag, getIntFlag, getStringArrayFlag, getStringFlag, parseCommandArgs, type FlagSchema } from "./args.js";
import type { ApiHandlerEnv } from "./commands/api.js";
import { decodeUtf8 } from "./crypto-ssh.js";
import { resolveRepoFromContext } from "./git-vfs.js";
import { nextHttpPage } from "./http.js";
import type { GhHttpTransport } from "./types.js";

type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid GitHub API object response");
  return value as Data;
}
function records(value: unknown): Data[] {
  if (!Array.isArray(value)) throw new Error("invalid GitHub API list response");
  return value.map(object);
}
function safeName(value: unknown, nested = false): string {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes(":") || value.includes("\0") || (!nested && value.includes("/"))) throw new Error("unsafe download path");
  const parts = value.endsWith("/") ? value.slice(0, -1).split("/") : value.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) throw new Error("unsafe download path");
  return value;
}

export async function handleRemoteArtifactCommand(
  env: ApiHandlerEnv & { readonly http: GhHttpTransport }, command: string, rawArgs: readonly string[],
): Promise<number | undefined> {
  const sub = rawArgs[0];
  if (!(command === "release" && ["create", "edit", "delete", "upload", "download", "delete-asset"].includes(sub ?? "")) && !(command === "run" && ["download", "watch", "view"].includes(sub ?? ""))) return undefined;
  const schemas: FlagSchema[] = sub === "download" ? [
    { short: "p", long: "pattern", type: "string[]" }, { short: "D", long: "dir", type: "string" },
    ...(command === "release" ? [
      { short: "A", long: "archive", type: "string" as const }, { short: "O", long: "output", type: "string" as const },
      { long: "clobber", type: "boolean" as const }, { long: "skip-existing", type: "boolean" as const },
    ] : [{ short: "n", long: "name", type: "string[]" as const }]),
  ] : sub === "create" || sub === "edit" ? [
    { short: "t", long: "title", type: "string" }, { short: "n", long: "notes", type: "string" },
    { short: "F", long: "notes-file", type: "string" }, { long: "body", type: "string" }, { long: "body-file", type: "string" },
    { short: "d", long: "draft", type: "boolean" }, { short: "p", long: "prerelease", type: "boolean" },
    { long: "target", type: "string" }, { long: "latest", type: "boolean" },
    ...(sub === "create" ? [{ long: "generate-notes", type: "boolean" as const }, { long: "verify-tag", type: "boolean" as const },
      { long: "notes-from-tag", type: "boolean" as const }, { long: "notes-start-tag", type: "string" as const }]
      : [{ long: "tag", type: "string" as const }, { long: "verify-tag", type: "boolean" as const }]),
  ] : sub === "delete" ? [{ long: "cleanup-tag", type: "boolean" }] : sub === "upload" ? [{ long: "clobber", type: "boolean" }] : sub === "delete-asset" ? [] : sub === "watch" ? [
    { long: "exit-status", type: "boolean" }, { short: "i", long: "interval", type: "string" }, { long: "compact", type: "boolean" },
  ] : [
    { long: "exit-status", type: "boolean" }, { long: "log", type: "boolean" }, { long: "log-failed", type: "boolean" },
    { short: "j", long: "job", type: "string" }, { short: "a", long: "attempt", type: "string" }, { short: "v", long: "verbose", type: "boolean" },
  ];
  const parsed = parseCommandArgs(rawArgs.slice(1), schemas);
  const flag = (name: string) => getStringFlag(parsed, name);
  const bool = (name: string) => getBoolFlag(parsed, name);
  if (sub === "view" && ((!bool("log") && !bool("log-failed")) || flag("json") !== undefined)) return undefined;
  const { context, backend, http, limits, writeOut } = env;
  const { signal } = context;
  if (parsed.help) { await writeOut(`Usage: gh ${command} ${sub} [${command === "release" ? "tag" : "run-id"}] [flags]\n`); return 0; }
  const allowed = new Set(["repo", "yes", ...schemas.map(schema => schema.long)]);
  for (const name of parsed.flags.keys()) if (!allowed.has(name)) throw new Error(`unknown flag: --${name}`);
  const positionals = [...parsed.positionals, ...parsed.passthrough];
  const selector = positionals[0];
  if (positionals.length > (sub === "upload" || sub === "create" ? Infinity : sub === "delete-asset" ? 2 : 1)) throw new Error("too many positional arguments");
  if (["create", "edit", "delete"].includes(sub!) && !selector) throw new Error("release tag required");
  if ((sub === "upload" || sub === "delete-asset") && (!selector || !positionals[1])) throw new Error("release tag and asset required");
  if ((sub === "watch" || sub === "view") && !selector && !flag("job")) throw new Error("run ID required");
  if (bool("clobber") && bool("skip-existing")) throw new Error("--clobber and --skip-existing cannot be combined");
  if (bool("log") && bool("log-failed")) throw new Error("--log and --log-failed cannot be combined");
  if (flag("output") && flag("dir")) throw new Error("--output and --dir cannot be combined");
  if (bool("notes-from-tag") && bool("generate-notes")) throw new Error("--notes-from-tag and --generate-notes cannot be combined");
  if (flag("notes-start-tag") && !bool("generate-notes")) throw new Error("--notes-start-tag requires --generate-notes");
  const archiveFormat = flag("archive");
  if (archiveFormat && !["zip", "tar.gz"].includes(archiveFormat)) throw new Error("archive format must be zip or tar.gz");
  if (archiveFormat && getStringArrayFlag(parsed, "pattern").length) throw new Error("--archive and --pattern cannot be combined");
  const explicit = parsed.repoFlag ?? context.env.GH_REPO;
  if (explicit && !explicit.includes("/")) throw new Error("repository must include OWNER/REPO");
  const coords = await resolveRepoFromContext(context, explicit, context.env.GH_HOST ?? backend.defaultHost, backend.getActiveUser());
  const base = coords.host === "github.com" ? "https://api.github.com/" : `https://${coords.host}/api/v3/`;
  const repo = `repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.name)}`;
  let requests = 0;
  const request = async (path: string, method = "GET", body: Uint8Array | Data = new Uint8Array(), binary = false) => {
    let url = new URL(path, base);
    const seen = new Set<string>();
    for (;;) {
      signal.throwIfAborted();
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("unsafe GitHub download URL");
      if (seen.has(url.href) || seen.size >= 10) throw new Error("GitHub redirect limit exceeded or repeated URL");
      seen.add(url.href);
      requests++;
      const response = await backend.dispatchHttp({ url: url.href, method, headers: {
        accept: binary ? "application/octet-stream" : "application/vnd.github+json",
        ...(method === "POST" || method === "PATCH" ? { "content-type": body instanceof Uint8Array ? "application/octet-stream" : "application/json" } : {}),
      }, body: body instanceof Uint8Array ? body : new TextEncoder().encode(JSON.stringify(body)), signal }, http, limits);
      signal.throwIfAborted();
      if (method === "GET" && [301, 302, 303, 307, 308].includes(response.status)) {
        const location = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "location")?.[1];
        if (!location) throw new Error("GitHub redirect has no location");
        // Authentication and allowed origins belong to the trusted transport on EVERY hop.
        url = new URL(location, url);
        continue;
      }
      if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}: ${decodeUtf8(response.body)}`);
      return response;
    }
  };
  const get = async (path: string) => object(JSON.parse(decodeUtf8((await request(path)).body)));
  const list = async (path: string, key?: string) => {
    const first = new URL(path, base);
    first.searchParams.set("per_page", "100");
    let next: string | undefined = first.href;
    const seen = new Set<string>();
    const items: Data[] = [];
    while (next) {
      if (seen.has(next)) throw new Error("GitHub pagination repeated a page");
      seen.add(next);
      const response = await request(next);
      const data: unknown = JSON.parse(decodeUtf8(response.body));
      const page = records(key ? object(data)[key] : data);
      if (page.length > limits.maxItems - items.length) throw new Error("gh item limit exceeded");
      items.push(...page);
      next = nextHttpPage(response.headers, next);
    }
    return items;
  };
  let outputBytes = 0;
  let files = 0;
  const charge = (bytes: number) => {
    if (bytes > limits.maxOutputBytes - outputBytes) throw new Error("gh output byte limit exceeded");
    outputBytes += bytes;
  };
  const archiveLimits = invocationLimits({ ...DEFAULT_ARCHIVE_LIMITS, maxArchiveBytes: limits.maxHttpBytes,
    maxEntryBytes: limits.maxOutputBytes, maxTotalBytes: limits.maxOutputBytes,
    maxMembers: Math.min(limits.maxItems, limits.maxFiles), maxBufferedFileBytes: limits.maxOutputBytes,
  }, context);
  const outDir = resolvePath(context.cwd, flag("dir") ?? ".");
  const prepare = async (path: string, directory = false, root = context.fs.root) => {
    const parts = path.split("/").filter(Boolean);
    let current = "";
    for (let index = 0; index < parts.length; index++) {
      current += `/${parts[index]}`;
      const parent = index < parts.length - 1 || directory;
      try {
        const stat = await statFusePath(context.fs, current, { signal, root, followFinal: false });
        if (stat.type === "symlink" || stat.type !== (parent ? "directory" : "file")) throw new Error("unsafe download destination");
      } catch (error) {
        if (!isFsError(error, "ENOENT")) throw error;
        if (parent) await mkdirFusePath(context.fs, current, { signal, root });
      }
    }
  };
  const save = async (path: string, data: Uint8Array, root = context.fs.root) => {
    if (++files > limits.maxFiles) throw new Error("gh file limit exceeded");
    await prepare(path, false, root);
    charge(data.length);
    try { await writeFileOutput(context, data, bytes => writeFuseFile(context.fs, path, bytes, { signal, root, flag: command === "run" || bool("clobber") ? "w" : "wx", noFollow: true })); }
    catch (error) {
      if (!isFsError(error, "EEXIST")) throw error;
      if (!bool("skip-existing")) throw new Error(`${path} already exists (use --clobber to overwrite or --skip-existing to skip)`);
    }
  };
  const patterns = await Promise.all(getStringArrayFlag(parsed, "pattern").map(pattern => compilePattern(pattern, {
    signal, remaining: archiveLimits.maxPatternSteps, exhausted() { throw new Error("gh pattern work limit exceeded"); },
  })));
  const matches = async (name: string) => {
    for (const match of patterns) if (await match(name)) return true;
    return patterns.length === 0;
  };

  if (command === "release") {
    // Admit all upload input before creating a release or deleting an existing asset.
    const uploads = [];
    if (sub === "create" || sub === "upload") {
      if (positionals.length - 1 > limits.maxFiles) throw new Error("gh file limit exceeded");
      const names = new Set<string>();
      for (const spec of positionals.slice(1)) {
        const hash = spec.indexOf("#");
        const path = resolvePath(context.cwd, hash < 0 ? spec : spec.slice(0, hash));
        const name = safeName(path.split("/").at(-1));
        if (names.has(name)) throw new Error(`duplicate asset name: ${name}`);
        names.add(name);
        uploads.push({ name, label: hash < 0 ? undefined : spec.slice(hash + 1), data: await readFuseFile(context.fs, path, { signal }) });
      }
    }
    let release: Data;
    if (sub === "create" || sub === "edit") {
      const notesFile = flag("notes-file") ?? flag("body-file");
      let notes = notesFile === undefined ? flag("notes") ?? flag("body") : notesFile === "-" ? await env.readStdinText()
        : decodeUtf8(await readFuseFile(context.fs, resolvePath(context.cwd, notesFile), { signal }));
      let title = flag("title");
      if (bool("verify-tag") || bool("notes-from-tag")) {
        const tag = object((await get(`${repo}/git/ref/tags/${encodeURIComponent(flag("tag") ?? selector!)}`)).object);
        if (bool("notes-from-tag")) {
          const data = await get(`${repo}/${tag.type === "tag" ? "git/tags" : "commits"}/${encodeURIComponent(String(tag.sha))}`);
          notes = String(tag.type === "tag" ? data.message : object(data.commit).message);
        }
      }
      if (bool("generate-notes")) {
        const generated = object(JSON.parse(decodeUtf8((await request(`${repo}/releases/generate-notes`, "POST", {
          tag_name: selector, target_commitish: flag("target"), previous_tag_name: flag("notes-start-tag"),
        })).body)));
        title ??= String(generated.name);
        notes = notes ? `${notes}\n\n${generated.body}` : String(generated.body);
      }
      const body: Data = {};
      if (sub === "create") Object.assign(body, { tag_name: selector, name: title ?? selector, body: notes ?? "", draft: bool("draft"), prerelease: bool("prerelease") });
      else {
        if (title !== undefined) body.name = title;
        if (notes !== undefined) body.body = notes;
        if (flag("tag") !== undefined) body.tag_name = flag("tag");
        for (const name of ["draft", "prerelease"]) if (parsed.flags.has(name)) body[name] = bool(name);
      }
      if (flag("target") !== undefined) body.target_commitish = flag("target");
      if (parsed.flags.has("latest")) body.make_latest = String(bool("latest"));
      const path = sub === "create" ? `${repo}/releases` : `${repo}/releases/${(await get(`${repo}/releases/tags/${encodeURIComponent(selector!)}`)).id}`;
      release = object(JSON.parse(decodeUtf8((await request(path, sub === "create" ? "POST" : "PATCH", body)).body)));
      if (sub === "edit" || uploads.length === 0) { if (release.html_url) await writeOut(`${release.html_url}\n`); return 0; }
    } else release = await get(`${repo}/releases/${selector ? `tags/${encodeURIComponent(selector)}` : "latest"}`);
    if (sub === "delete") {
      await request(`${repo}/releases/${release.id}`, "DELETE");
      if (bool("cleanup-tag")) await request(`${repo}/git/refs/tags/${encodeURIComponent(selector!)}`, "DELETE");
      return 0;
    }
    const path = `${repo}/releases/${release.id}/assets`;
    if (sub === "download" && archiveFormat) {
      const name = safeName(`${coords.name}-${release.tag_name}.${archiveFormat}`);
      const data = (await request(`${repo}/${archiveFormat === "zip" ? "zipball" : "tarball"}/${encodeURIComponent(String(release.tag_name))}`)).body;
      if (flag("output") === "-") { charge(data.length); await writeBytes(context.stdout, data, signal); }
      else await save(flag("output") ? resolvePath(context.cwd, flag("output")!) : resolvePath(outDir, name), data);
      return 0;
    }
    const assets = sub === "create" ? [] : await list(path);
    if (sub === "delete-asset") {
      const asset = assets.find(item => item.name === positionals[1]);
      if (!asset) throw new Error(`asset ${positionals[1]} not found`);
      await request(`${repo}/releases/assets/${asset.id}`, "DELETE");
      return 0;
    }
    if (sub === "upload" || sub === "create") {
      for (const { name, data, label } of uploads) {
        const existing = assets.find(item => item.name === name);
        if (existing && !bool("clobber")) throw new Error(`asset ${name} already exists (use --clobber to overwrite)`);
        const upload = new URL(String(release.upload_url).split("{")[0]!);
        upload.searchParams.set("name", name);
        if (label !== undefined) upload.searchParams.set("label", label);
        if (existing) await request(`${repo}/releases/assets/${existing.id}`, "DELETE");
        const uploaded = object(JSON.parse(decodeUtf8((await request(upload.href, "POST", data)).body)));
        if (existing) assets.splice(assets.indexOf(existing), 1);
        assets.push({ ...uploaded, name });
      }
      if (sub === "create" && release.html_url) await writeOut(`${release.html_url}\n`);
      return 0;
    }
    const selected: Data[] = [];
    for (const asset of assets) if (await matches(String(asset.name))) selected.push(asset);
    if (!selected.length) throw new Error("no assets match the selection");
    if (flag("output") && selected.length !== 1) throw new Error("--output requires exactly one asset");
    for (const asset of selected) {
      const name = safeName(asset.name);
      const data = (await request(`${repo}/releases/assets/${asset.id}`, "GET", undefined, true)).body;
      if (flag("output") === "-") { charge(data.length); await writeBytes(context.stdout, data, signal); }
      else await save(flag("output") ? resolvePath(context.cwd, flag("output")!) : resolvePath(outDir, name), data);
    }
    return 0;
  }
  if (sub === "download") {
    const artifacts = await list(`${repo}/actions/${selector ? `runs/${encodeURIComponent(selector)}/` : ""}artifacts`, "artifacts");
    const names = getStringArrayFlag(parsed, "name");
    const selected: Data[] = [];
    const found = new Set<string>();
    for (const artifact of artifacts) {
      const name = String(artifact.name);
      if (!found.has(name) && (names.length ? names.includes(name) : await matches(name))) { selected.push(artifact); found.add(name); }
    }
    if (!selected.length) throw new Error("no artifacts match the selection");
    for (const artifact of selected) {
      if (artifact.expired) throw new Error(`artifact ${artifact.name} has expired`);
      const root = selected.length === 1 ? outDir : resolvePath(outDir, safeName(artifact.name));
      const archive = await readZipArchive((await request(`${repo}/actions/artifacts/${artifact.id}/zip`)).body,
        { ...archiveLimits, maxTotalBytes: Math.min(archiveLimits.maxTotalBytes, limits.maxOutputBytes - outputBytes), maxMembers: Math.min(archiveLimits.maxMembers, limits.maxFiles - files) }, signal);
      for (const entry of archive.entries) { safeName(entry.name, true); if (entry.symlink) throw new Error("ZIP symlinks are not supported for artifact downloads"); }
      await prepare(root, true);
      const destination = await resolveFusePath(context.fs, root, { signal, followFinal: false });
      try {
        if (destination.attr.type !== "directory") throw new Error("unsafe download destination");
        for (const entry of archive.entries) {
          signal.throwIfAborted();
          if (entry.directory) { await prepare(entry.name, true, destination.ino); continue; }
          const data = await collectBytes(decodeZipEntry(entry, archiveLimits, signal), { signal, ...(Number.isFinite(limits.maxOutputBytes) ? { maxBytes: limits.maxOutputBytes - outputBytes } : {}) });
          await save(entry.name, data, destination.ino);
        }
      } finally { await destination.forget(); }
    }
    return 0;
  }
  let runPath = `${repo}/actions/runs/${encodeURIComponent(selector ?? "")}`;
  let selectedJob: Data | undefined;
  if (flag("job")) {
    selectedJob = await get(`${repo}/actions/jobs/${encodeURIComponent(flag("job")!)}`);
    if (selector && String(selectedJob.run_id) !== selector) throw new Error("job does not belong to the selected run");
    runPath = `${repo}/actions/runs/${selectedJob.run_id}`;
  }
  if (flag("attempt")) {
    const attempt = getIntFlag(parsed, "attempt", 0);
    if (attempt < 1) throw new Error("attempt must be positive");
    runPath += `/attempts/${attempt}`;
  }
  if (sub === "watch") {
    const interval = getIntFlag(parsed, "interval", 3);
    if (interval < 1 || interval > 2147483) throw new Error("interval must be between 1 and 2147483 seconds");
    for (;;) {
      const run = await get(runPath);
      await writeOut(`${run.name} (${run.id})\t${run.status}\t${run.conclusion ?? ""}\n`);
      if (run.status === "completed") return bool("exit-status") && run.conclusion !== "success" ? 1 : 0;
      if (requests >= limits.maxHttpRequests) throw new Error("gh HTTP request limit exceeded");
      await new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, interval * 1000);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
  }
  const run = await get(runPath);
  if (run.status !== "completed") throw new Error("run is still in progress; logs are unavailable until completion");
  const jobs = selectedJob ? [selectedJob] : await list(`${runPath}/jobs`, "jobs");
  const failed = (conclusion: unknown) => ["failure", "timed_out", "action_required", "startup_failure"].includes(String(conclusion));
  const selected = jobs.filter(job => job.conclusion !== "skipped" && (!bool("log-failed") || failed(job.conclusion)));
  if (selected.length) {
    const archive = await readZipArchive((await request(`${runPath}/logs`)).body, archiveLimits, signal);
    for (const job of selected) {
      // GitHub removes slashes/colons and truncates ZIP job names to 90 UTF-16 units.
      const name = decodeUtf8(new TextEncoder().encode(String(job.name).split("/").join("").split(":").join("").slice(0, 90).trim()));
      const steps = records(job.steps ?? []).sort((left, right) => Number(left.number) - Number(right.number)).map(step => ({
        step, entry: archive.entries.find(entry => entry.name.startsWith(`${name}/${step.number}_`) && entry.name.endsWith(".txt")),
      }));
      const segments: { step?: Data; entry?: typeof archive.entries[number] }[] = [];
      if (steps.some(item => item.entry)) {
        for (const { step, entry } of steps) if (entry && (!bool("log-failed") || failed(step.conclusion))) segments.push({ step, entry });
      } else {
        const entries = archive.entries.filter(entry => {
          const underscore = entry.name.indexOf("_");
          const ordinal = entry.name.slice(0, underscore);
          return underscore > 0 && Number.isSafeInteger(Number(ordinal)) && entry.name.slice(underscore + 1) === `${name}.txt`;
        });
        const entry = entries.find(entry => !entry.name.startsWith("-")) ?? entries[0];
        segments.push(entry ? { entry } : {});
      }
      for (const segment of segments) {
        if (segment.entry?.symlink || segment.entry?.directory) throw new Error("invalid job log archive entry");
        const data = segment.entry
          ? await collectBytes(decodeZipEntry(segment.entry, archiveLimits, signal), { signal, ...(Number.isFinite(limits.maxOutputBytes) ? { maxBytes: limits.maxOutputBytes - outputBytes } : {}) })
          : (await request(`${repo}/actions/jobs/${job.id}/logs`)).body;
        charge(data.length);
        for (const line of new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(data).split("\n").filter((line, index, lines) => line || index < lines.length - 1)) {
          let sanitized = "";
          for (const character of line.endsWith("\r") ? line.slice(0, -1) : line) {
            const code = character.charCodeAt(0);
            sanitized += code < 32 && ![9, 11, 13].includes(code) || code >= 128 && code <= 159
              ? `^${String.fromCharCode((code & 31) + 64)}` : character;
          }
          await writeOut(`${job.name}\t${segment.step?.name ?? "UNKNOWN STEP"}\t${sanitized}\n`);
        }
      }
    }
  }
  return bool("exit-status") && run.conclusion !== "success" ? 1 : 0;
}
