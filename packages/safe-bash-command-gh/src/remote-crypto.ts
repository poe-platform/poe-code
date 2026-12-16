import { resolvePath } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { sha512 } from "@noble/hashes/sha2.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { sha256 } from "safe-bash-checksum-engine/sha256";
import { hsalsa, secretbox } from "@noble/ciphers/salsa.js";
import { u32 } from "@noble/ciphers/utils.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { getBoolFlag, getIntFlag, getStringFlag, parseCommandArgs, type FlagSchema } from "./args.js";
import { base64ToBytes, bytesToBase64, bytesToHex, decodeUtf8, encodeUtf8 } from "./crypto-ssh.js";
import { parseRepoSpec, resolveRepoFromContext } from "./git-vfs.js";
import { nextHttpPage } from "./http.js";
import type { ApiHandlerEnv } from "./commands/api.js";
import type { GhHttpTransport, GhOpenSslProvider } from "./types.js";

export async function sealGitHubSecret(value: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array> {
  if (publicKey.length !== 32) throw new Error("invalid GitHub secret public key");
  let ephemeral: CryptoKeyPair;
  try {
    const pair = await globalThis.crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
    if (!("privateKey" in pair)) throw new Error();
    ephemeral = pair;
  } catch { throw new Error("secret encryption requires WebCrypto X25519 support"); }
  let shared: Uint8Array | undefined;
  const key = new Uint8Array(32);
  try {
    const recipient = await crypto.subtle.importKey("raw", new Uint8Array(publicKey), "X25519", false, []);
    shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: recipient }, ephemeral.privateKey, 256));
    // crypto_box_beforenm: HSalsa20(shared X25519 secret, zero nonce).
    hsalsa(u32(encodeUtf8("expand 32-byte k")), u32(shared), new Uint32Array(4), u32(key));
    const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
    const nonce = blake2b.create({ dkLen: 24 }).update(ephemeralPublic).update(publicKey).digest();
    const sealed = new Uint8Array(value.length + 48);
    sealed.set(ephemeralPublic);
    sealed.set(secretbox(key, nonce).seal(value), 32);
    return sealed;
  } catch { throw new Error("secret encryption failed"); }
  finally { shared?.fill(0); key.fill(0); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid crypto API response");
  return value as Record<string, unknown>;
}
function requiredString(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("invalid crypto API response");
  return value;
}
function parseJson(text: string): unknown {
  try { return JSON.parse(text); }
  catch { throw new Error("invalid attestation or crypto API JSON"); }
}

// GitHub's bundle blobs use the raw Snappy block format (not framed streams).
async function decompressBundle(input: Uint8Array, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  let offset = 0;
  const byte = () => {
    const value = input[offset++];
    if (value === undefined) throw new Error("truncated Snappy attestation bundle");
    return value;
  };
  let size = 0;
  for (let shift = 0; ; shift += 7) {
    const value = byte();
    if (shift === 28 && value > 15) throw new Error("invalid Snappy bundle length");
    size += (value & 127) * 2 ** shift;
    if (value < 128) break;
  }
  if (size > limit) throw new Error("gh attestation bundle byte limit exceeded");
  const output = new Uint8Array(size);
  let written = 0;
  let turnBytes = 0;
  while (offset < input.length) {
    signal.throwIfAborted();
    const tag = byte();
    const kind = tag & 3;
    let length: number;
    if (kind === 0) {
      length = tag >>> 2;
      if (length >= 60) {
        const count = length - 59;
        length = 0;
        for (let i = 0; i < count; i++) length += byte() * 2 ** (8 * i);
      }
      length++;
      if (length > size - written || length > input.length - offset) throw new Error("invalid Snappy bundle literal");
      output.set(input.subarray(offset, offset + length), written);
      offset += length;
      written += length;
    } else {
      length = kind === 1 ? 4 + ((tag >>> 2) & 7) : 1 + (tag >>> 2);
      let distance = kind === 1 ? (tag & 224) * 8 + byte() : 0;
      if (kind !== 1) for (let i = 0; i < (kind === 2 ? 2 : 4); i++) distance += byte() * 2 ** (8 * i);
      if (!distance || distance > written || length > size - written) throw new Error("invalid Snappy bundle back-reference");
      // Copy bytewise because Snappy permits overlapping back-references.
      for (let i = 0; i < length; i++) { output[written] = output[written - distance]!; written++; }
    }
    turnBytes += length;
    if (turnBytes >= 16384) { await yieldTurn(signal); turnBytes = 0; }
  }
  if (written !== size) throw new Error("truncated Snappy attestation bundle");
  return output;
}

export async function handleRemoteCryptoCommand(
  env: ApiHandlerEnv & { readonly http: GhHttpTransport; readonly openssl?: Partial<GhOpenSslProvider> | undefined },
  command: string,
  rawArgs: readonly string[],
): Promise<number | undefined> {
  const sub = rawArgs[0];
  if (command === "attestation" && sub === "trusted-root") throw new Error("attestation trusted-root requires a trusted TUF client; injected HTTP alone cannot establish trust");
  const download = command === "attestation" && sub === "download";
  const secret = command === "secret" && sub === "set";
  const release = command === "release" && (sub === "verify" || sub === "verify-asset");
  if (!secret && !release && !download && !(command === "attestation" && sub === "verify")) return undefined;
  const { context, backend, http, openssl, limits, writeOut } = env;
  const schemas: FlagSchema[] = secret ? [
    { short: "b", long: "body", type: "string" }, { short: "f", long: "env-file", type: "string" },
    { short: "e", long: "env", type: "string" }, { short: "o", long: "org", type: "string" },
    { short: "u", long: "user", type: "boolean" }, { short: "a", long: "app", type: "string" },
    { short: "v", long: "visibility", type: "string" },
  ] : download ? [
    { short: "o", long: "owner", type: "string" },
    { short: "d", long: "digest-alg", type: "string" },
    { short: "L", long: "limit", type: "string" },
    { long: "hostname", type: "string" },
    { long: "predicate-type", type: "string" },
  ] : [
    { short: "o", long: "owner", type: "string" }, { short: "b", long: "bundle", type: "string" },
    { long: "format", type: "string" }, { long: "json", type: "boolean" },
  ];
  const parsed = parseCommandArgs(rawArgs.slice(1), schemas);
  if (parsed.help) {
    await writeOut(`Usage: gh ${command} ${sub} [flags]\n${secret ? "Encrypts secrets with GitHub-compatible sealed boxes." : "Requires an explicit trusted crypto provider in HTTP mode."}\n`);
    return 0;
  }
  const allowed = new Set(["repo", ...schemas.map(schema => schema.long)]);
  for (const flag of parsed.flags.keys()) if (!allowed.has(flag)) throw new Error(`unsupported crypto flag: --${flag}`);
  if (parsed.passthrough.length || parsed.positionals.length > (sub === "verify-asset" ? 2 : 1)) throw new Error("unexpected crypto command arguments");
  if (!secret && !download && typeof openssl?.verifyAttestationSignature !== "function") {
    throw new Error("not supported with injected HTTP: requires explicit openssl.verifyAttestationSignature provider");
  }
  const flag = (name: string) => getStringFlag(parsed, name);
  const org = flag("org");
  const owner = flag("owner");
  const downloadLimit = download ? getIntFlag(parsed, "limit", 30) : limits.maxItems;
  if (download && downloadLimit < 1) throw new Error("attestation limit must be positive");
  if (download && Boolean(owner) === Boolean(parsed.repoFlag)) throw new Error("specify exactly one of --owner or --repo");
  const digestAlgorithm = flag("digest-alg") ?? "sha256";
  if (download && !["sha256", "sha512"].includes(digestAlgorithm)) throw new Error("unsupported artifact digest algorithm");
  const user = getBoolFlag(parsed, "user");
  const environment = flag("env");
  if (secret && [Boolean(org), user, Boolean(environment)].filter(Boolean).length > 1) throw new Error("choose one secret scope: org, user or env");
  if (release && (owner || flag("bundle"))) throw new Error("release verification requires the repository's remote release attestation");
  const format = flag("format");
  if (format && format !== "json") throw new Error("unsupported verification format");
  const repoFlag = parsed.repoFlag ?? context.env.GH_REPO;
  let host = flag("hostname") ?? context.env.GH_HOST ?? backend.defaultHost;
  let repoName: string | undefined;
  let repoPath: string | undefined;
  if (repoFlag) host = parseRepoSpec(repoFlag, host, backend.getActiveUser()).host;
  if (!org && !user && !(owner && !parsed.repoFlag && !release)) {
    const coords = await resolveRepoFromContext(context, repoFlag, host, backend.getActiveUser());
    host = coords.host;
    repoName = `${coords.owner}/${coords.name}`;
    repoPath = `repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.name)}`;
  }
  const baseUrl = host === "github.com" ? "https://api.github.com/" : `https://${host}/api/v3/`;
  const request = async (path: string, method = "GET", body?: unknown) => {
    context.signal.throwIfAborted();
    const url = new URL(path, baseUrl);
    if (url.protocol !== "https:") throw new Error("crypto requests require HTTPS");
    const response = await backend.dispatchHttp({ url: url.href, method,
      headers: { accept: "application/vnd.github+json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? new Uint8Array() : encodeUtf8(JSON.stringify(body)), signal: context.signal,
    }, http, limits);
    context.signal.throwIfAborted();
    // Neither secret API errors nor crypto providers may echo private material.
    if (response.status < 200 || response.status >= 300) throw new Error(`crypto API request failed (HTTP ${response.status})`);
    return response;
  };
  const get = async (path: string) => object(parseJson(decodeUtf8((await request(path)).body)));
  const readFile = (path: string) => readFuseFile(context.fs, resolvePath(context.cwd, path), { signal: context.signal });

  if (secret) {
    const app = flag("app") ?? (user ? "codespaces" : "actions");
    if (!["actions", "codespaces", "dependabot"].includes(app) || (user && app !== "codespaces") || (environment && app !== "actions")) throw new Error("unsupported secret app for this scope");
    const visibility = flag("visibility");
    if (visibility && (!org || !["all", "private", "selected"].includes(visibility))) throw new Error("invalid secret visibility or scope");
    const path = org ? `orgs/${encodeURIComponent(org)}/${app}/secrets` : user ? "user/codespaces/secrets" : environment ? `${repoPath}/environments/${encodeURIComponent(environment)}/secrets` : `${repoPath}/${app}/secrets`;
    const values = new Map<string, string>();
    const envFile = flag("env-file");
    if (envFile) {
      if (parsed.positionals.length || flag("body") !== undefined) throw new Error("env-file cannot be combined with name or body");
      const text = envFile === "-" ? await env.readStdinText() : decodeUtf8(await readFile(envFile));
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const equals = trimmed.indexOf("=");
        if (equals < 1) throw new Error("invalid secret env-file entry");
        values.set(trimmed.slice(0, equals).trim(), trimmed.slice(equals + 1).trim());
        if (values.size > limits.maxItems) throw new Error("gh item limit exceeded");
      }
    } else {
      const name = parsed.positionals[0];
      if (!name) throw new Error("secret name required");
      values.set(name, flag("body") ?? (await env.readStdinText()).trim());
    }
    if (!values.size) throw new Error("no secrets provided");
    if (values.size > limits.maxItems) throw new Error("gh item limit exceeded");
    for (const name of values.keys()) if (!name || Array.from(name).some(c => !"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".includes(c))) throw new Error("invalid secret name");
    const key = await get(`${path}/public-key`);
    const publicKey = requiredString(key.key);
    const keyId = requiredString(key.key_id);
    for (const [name, value] of values) {
      context.signal.throwIfAborted();
      let encrypted: { encrypted_value: string; key_id: string };
      if (typeof openssl?.encryptSecretForGitHub === "function") {
        try {
          const result = await openssl.encryptSecretForGitHub(value, publicKey, keyId);
          if (typeof result?.encrypted_value !== "string" || !result.encrypted_value || result.key_id !== keyId) throw new Error();
          encrypted = { encrypted_value: result.encrypted_value, key_id: keyId };
        } catch { throw new Error("secret encryption provider failed"); }
      } else {
        const recipient = base64ToBytes(publicKey);
        if (bytesToBase64(recipient) !== publicKey) throw new Error("invalid GitHub secret public key");
        const plaintext = encodeUtf8(value);
        try { encrypted = { encrypted_value: bytesToBase64(await sealGitHubSecret(plaintext, recipient)), key_id: keyId }; }
        finally { plaintext.fill(0); }
      }
      await request(`${path}/${encodeURIComponent(name)}`, "PUT", { ...encrypted, ...(org ? { visibility: visibility ?? "private" } : {}) });
    }
    await writeOut(envFile ? "✓ Imported secrets from file\n" : `✓ Set ${app === "actions" ? "Actions" : app} secret ${parsed.positionals[0]}\n`);
    return 0;
  }

  let tag: string | undefined;
  let refDigest: string | undefined;
  let refAlgorithm: string | undefined;
  let bytes: Uint8Array;
  let expectedDigest: string;
  let algorithm = "sha256";
  const file = sub === "verify-asset" ? parsed.positionals.at(-1) : !release ? parsed.positionals[0] : undefined;
  if (release) {
    tag = sub === "verify-asset" ? parsed.positionals.length === 2 ? parsed.positionals[0] : undefined : parsed.positionals[0];
    if (sub === "verify-asset" && !file) throw new Error("artifact path required for release verify-asset");
    tag ??= requiredString((await get(`${repoPath}/releases/latest`)).tag_name);
    refDigest = requiredString(object((await get(`${repoPath}/git/ref/${encodeURIComponent(`tags/${tag}`)}`)).object).sha);
    if (![40, 64].includes(refDigest.length) || Array.from(refDigest).some(c => !"0123456789abcdef".includes(c))) throw new Error("invalid release Git reference digest");
    refAlgorithm = refDigest.length === 40 ? "sha1" : "sha256";
  }
  if (file) {
    if (download && file.startsWith("oci://")) throw new Error("attestation download of OCI images requires a trusted OCI registry client");
    bytes = await readFile(file);
    algorithm = download ? digestAlgorithm : "sha256";
    expectedDigest = bytesToHex(algorithm === "sha512" ? sha512(bytes) : sha256(bytes));
  } else if (release) {
    bytes = encodeUtf8(refDigest!);
    expectedDigest = refDigest!;
    algorithm = refAlgorithm!;
  } else throw new Error(`artifact path required for attestation ${sub}`);

  const bundles: unknown[] = [];
  let bundleBytes = bytes.length;
  const getBundle = async (path: string): Promise<unknown> => {
    const response = await request(path);
    let decoded = response.body;
    let bundle: unknown;
    try { bundle = JSON.parse(decodeUtf8(decoded)); }
    catch {
      decoded = await decompressBundle(decoded, Math.min(limits.maxInputBytes, limits.maxHttpBytes) - bundleBytes, context.signal);
      bundle = parseJson(decodeUtf8(decoded));
    }
    bundleBytes += decoded.length;
    if (bundleBytes > Math.min(limits.maxInputBytes, limits.maxHttpBytes)) throw new Error("gh attestation bundle byte limit exceeded");
    return object(bundle);
  };
  const bundleFile = flag("bundle");
  if (bundleFile) {
    const text = decodeUtf8(await readFile(bundleFile)).trim();
    // gh download writes JSONL; a single pretty-printed bundle is also accepted.
    try { bundles.push(JSON.parse(text)); }
    catch { for (const line of text.split("\n")) if (line.trim()) bundles.push(parseJson(line)); }
  } else {
    const scope = repoPath ?? `orgs/${encodeURIComponent(requiredString(owner))}`;
    const url = new URL(`${scope}/attestations/${release ? `${refAlgorithm}:${refDigest}` : `${algorithm}:${expectedDigest}`}`, baseUrl);
    url.searchParams.set("per_page", String(Math.min(limits.maxItems, downloadLimit, 100)));
    if (release) url.searchParams.set("predicate_type", "release");
    let next: string | undefined = url.href;
    const seen = new Set<string>();
    while (next) {
      if (seen.has(next)) throw new Error("GitHub pagination repeated a page");
      seen.add(next);
      const response = await request(next);
      const attestations = object(parseJson(decodeUtf8(response.body))).attestations;
      if (!Array.isArray(attestations)) throw new Error("invalid attestation API response");
      for (const entry of attestations) {
        if (download && bundles.length >= downloadLimit) break;
        if (bundles.length >= limits.maxItems) throw new Error("gh item limit exceeded");
        const item = object(entry);
        // The API's inline bundle is complete; no blob request is needed when present.
        bundles.push(item.bundle ?? await getBundle(requiredString(item.bundle_url)));
      }
      next = download && bundles.length >= downloadLimit ? undefined : nextHttpPage(response.headers, next);
    }
  }
  if (download) {
    if (!bundles.length) {
      await writeOut(`No attestations found for ${file}\n`);
      return 0;
    }
    const predicateType = flag("predicate-type");
    const selected = predicateType ? bundles.filter(bundle => {
      const envelope = object(object(bundle).dsseEnvelope);
      return object(parseJson(decodeUtf8(base64ToBytes(requiredString(envelope.payload))))).predicateType === predicateType;
    }) : bundles;
    if (!selected.length) throw new Error(`no attestations found with predicate type: ${predicateType}`);
    const name = `${algorithm}:${expectedDigest}.jsonl`;
    const message = `Wrote attestations to file ${name}.\nAny previous content has been overwritten\n\nThe trusted metadata is now available at ${name}\n`;
    const lines: string[] = [];
    let outputBytes = encodeUtf8(message).length;
    for (const bundle of selected) {
      const line = `${JSON.stringify(object(bundle))}\n`;
      outputBytes += encodeUtf8(line).length;
      if (outputBytes > limits.maxOutputBytes) throw new Error("gh output byte limit exceeded");
      lines.push(line);
    }
    const data = encodeUtf8(lines.join(""));
    await writeFileOutput(context, data, bytes => writeFuseFile(context.fs, resolvePath(context.cwd, name), bytes, { signal: context.signal, noFollow: true }));
    await writeOut(message);
    return 0;
  }
  if (!bundles.length) throw new Error("no attestations found");
  if (bundles.length > limits.maxItems) throw new Error("gh item limit exceeded");
  const results: Awaited<ReturnType<GhOpenSslProvider["verifyAttestationSignature"]>>[] = [];
  for (const bundle of bundles) {
    context.signal.throwIfAborted();
    if (release) {
      const envelope = object(object(bundle).dsseEnvelope);
      const statement = object(parseJson(decodeUtf8(base64ToBytes(requiredString(envelope.payload)))));
      const predicate = object(statement.predicate);
      if (predicate.tag !== tag) continue;
      if (requiredString(predicate.repository).toLowerCase() !== repoName?.toLowerCase()) throw new Error("release attestation repository mismatch");
      if (statement.predicateType !== "https://in-toto.io/attestation/release/v0.1") throw new Error("invalid release attestation predicate");
      const subjects = statement.subject;
      if (!Array.isArray(subjects) || !subjects.some(subject => object(object(subject).digest)[refAlgorithm!] === refDigest) || (file && !subjects.some(subject => object(object(subject).digest).sha256 === expectedDigest))) throw new Error("release attestation subject mismatch");
    }
    let result: Awaited<ReturnType<GhOpenSslProvider["verifyAttestationSignature"]>>;
    try {
      const value = await openssl!.verifyAttestationSignature!(bundle, bytes);
      if (value?.verified !== true || (value.subjectDigest !== expectedDigest && value.subjectDigest !== `${algorithm}:${expectedDigest}`) || typeof value.repository !== "string" || !value.repository.includes("/") || typeof value.issuer !== "string" || !value.issuer || typeof value.workflowRef !== "string" || (repoName && value.repository.toLowerCase() !== repoName.toLowerCase()) || (owner && value.repository.split("/")[0]!.toLowerCase() !== owner.toLowerCase())) throw new Error();
      result = { verified: true, subjectDigest: value.subjectDigest, repository: value.repository, issuer: value.issuer, workflowRef: value.workflowRef };
    } catch { throw new Error("attestation verification provider failed or rejected the artifact policy"); }
    context.signal.throwIfAborted();
    results.push(result);
  }
  if (!results.length) throw new Error("no matching release attestation found");
  if (release && results.length !== 1) throw new Error("duplicate release attestations found");
  if (format === "json" || getBoolFlag(parsed, "json")) await writeOut(`${JSON.stringify(results, null, 2)}\n`);
  else if (release) await writeOut(`✓ Verification succeeded! Digest ${results[0]!.subjectDigest} signed by ${results[0]!.issuer} for ${results[0]!.repository}\n`);
  else await writeOut(`Loaded digest ${results[0]!.subjectDigest} for file://${file}\n✓ Verification succeeded!\n`);
  return 0;
}
