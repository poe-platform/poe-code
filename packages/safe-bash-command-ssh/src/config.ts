import {FsError, type CommandContext} from "safe-bash-contracts";
import {readFuseDirectory, readFuseFile} from "safe-bash-contracts/filesystem";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";

export type SshConfig = Map<string, string[]>;

const booleanDefaults: Record<string, string> = {
  batchmode: "no", checkhostip: "no", compression: "no", clearallforwardings: "no",
  exitonforwardfailure: "no", forwardx11: "no", forwardx11trusted: "yes", gatewayports: "no",
  hashknownhosts: "no", hostbasedauthentication: "no", identitiesonly: "no",
  kbdinteractiveauthentication: "yes", passwordauthentication: "yes", permitlocalcommand: "no",
  proxyusefdpass: "no", stdinnull: "no", forkafterauthentication: "no", streamlocalbindunlink: "no",
  tcpkeepalive: "yes", visualhostkey: "no", canonicalizefallbacklocal: "yes",
};
const integerDefaults: Record<string, string> = {
  canonicalizemaxdots: "1", connectionattempts: "1", numberofpasswordprompts: "3",
  serveralivecountmax: "3", serveraliveinterval: "0", requiredrsasize: "1024",
};
const choices: Record<string, readonly string[]> = {
  addressfamily: ["any", "inet", "inet6"], requesttty: ["auto", "no", "yes", "force"],
  sessiontype: ["default", "none", "subsystem"], stricthostkeychecking: ["ask", "true", "false", "accept-new"],
  pubkeyauthentication: ["true", "false", "unbound", "host-bound"],
  verifyhostkeydns: ["false", "true", "ask"], updatehostkeys: ["true", "false", "ask"],
  canonicalizehostname: ["false", "true", "always"], controlmaster: ["false", "true", "auto", "ask", "autoask"],
  loglevel: ["INFO", "QUIET", "FATAL", "ERROR", "VERBOSE", "DEBUG", "DEBUG1", "DEBUG2", "DEBUG3"],
  fingerprinthash: ["SHA256", "MD5"],
};
const algorithmDefaults: Record<string, string> = {
  ciphers: "chacha20-poly1305@openssh.com,aes128-ctr,aes192-ctr,aes256-ctr,aes128-gcm@openssh.com,aes256-gcm@openssh.com",
  macs: "umac-64-etm@openssh.com,umac-128-etm@openssh.com,hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com,hmac-sha1-etm@openssh.com,umac-64@openssh.com,umac-128@openssh.com,hmac-sha2-256,hmac-sha2-512,hmac-sha1",
  kexalgorithms: "sntrup761x25519-sha512@openssh.com,curve25519-sha256,curve25519-sha256@libssh.org,ecdh-sha2-nistp256,ecdh-sha2-nistp384,ecdh-sha2-nistp521,diffie-hellman-group-exchange-sha256,diffie-hellman-group16-sha512,diffie-hellman-group18-sha512,diffie-hellman-group14-sha256",
};
const textDefaults: Record<string, string | undefined> = {
  user: undefined, hostname: undefined, port: "22", identityfile: undefined, certificatefile: undefined,
  forwardagent: "no", connecttimeout: "none", controlpersist: "no", controlpath: undefined,
  proxycommand: undefined, proxyjump: undefined, remotecommand: undefined, localcommand: undefined,
  bindaddress: undefined, bindinterface: undefined, hostkeyalias: undefined, identityagent: undefined,
  userknownhostsfile: undefined, globalknownhostsfile: "/etc/ssh/ssh_known_hosts /etc/ssh/ssh_known_hosts2",
  sendenv: undefined, setenv: undefined, localforward: undefined, remoteforward: undefined,
  dynamicforward: undefined, escapechar: "~", ipqos: "lowdelay throughput", tag: undefined,
};
const multiple = new Set(["identityfile", "certificatefile", "localforward", "remoteforward", "dynamicforward"]);
const words = new Set(["sendenv", "setenv", "userknownhostsfile", "globalknownhostsfile", "ipqos", "localforward", "remoteforward"]);
const commands = new Set(["proxycommand", "remotecommand", "localcommand"]);

export function matchesSshPattern(value: string, pattern: string): boolean {
  let v = 0, p = 0, star = -1, retry = 0;
  while (v < value.length) {
    if (pattern[p] === "?" || pattern[p] === value[v]) { v++; p++; }
    else if (pattern[p] === "*") { star = p++; retry = v; }
    else if (star >= 0) { p = star + 1; v = ++retry; }
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

function matches(value: string, patterns: readonly string[]): boolean {
  let matched = false;
  for (const pattern of patterns) {
    const negative = pattern.startsWith("!");
    if (!matchesSshPattern(value, negative ? pattern.slice(1) : pattern)) continue;
    if (negative) return false;
    matched = true;
  }
  return matched;
}

// ssh_config permits whitespace or '=' after a keyword, and quoted arguments.
export function configLine(line: string): {key: string; values: string[]} | undefined {
  let i = 0;
  const space = (c: string | undefined) => c !== undefined && " \t\r\n".includes(c);
  while (space(line[i])) i++;
  if (i === line.length || line[i] === "#") return undefined;
  const start = i;
  while (i < line.length && !space(line[i]) && line[i] !== "=") i++;
  const key = line.slice(start, i).toLowerCase();
  while (space(line[i])) i++;
  if (line[i] === "=") i++;
  while (space(line[i])) i++;
  if (commands.has(key)) {
    const value = line.slice(i).trimEnd();
    if (!value) throw new PublicDiagnostic(`no argument after keyword "${key}"`);
    return {key, values: [value]};
  }
  const values: string[] = [];
  while (i < line.length && line[i] !== "#") {
    let value = "", quote = "";
    while (i < line.length) {
      const c = line[i++]!;
      if (c === "\\" && (line[i] === '"' || line[i] === "'" || line[i] === "\\" || (!quote && line[i] === " "))) value += line[i++]!;
      else if (quote === c) quote = "";
      else if (!quote && (c === '"' || c === "'")) quote = c;
      else if (!quote && space(c)) break;
      else value += c;
    }
    if (quote) throw new PublicDiagnostic("invalid quotes");
    values.push(value);
    while (space(line[i])) i++;
  }
  if (!values.length) throw new PublicDiagnostic(`no argument after keyword "${key}"`);
  return {key, values};
}

export function setSshOption(config: SshConfig, key: string, values: string[]): void {
  if (![booleanDefaults, integerDefaults, choices, textDefaults, algorithmDefaults].some(table => Object.hasOwn(table, key))) {
    throw new PublicDiagnostic(`Bad configuration option: ${key}`);
  }
  if (!values.length || values.some(value => !value.length)) throw new PublicDiagnostic(`no argument after keyword "${key}"`);
  if (values.length > 1 && !words.has(key)) throw new PublicDiagnostic(`keyword ${key} extra arguments at end of line`);
  let value = values.join(" ");
  if (key === "localforward" && values.length === 2) {
    const destination = values[1]!;
    const colon = destination.lastIndexOf(":");
    if (colon > 0 && !destination.startsWith("[") && !destination.includes("/")) {
      value = `${values[0]} [${destination.slice(0, colon)}]${destination.slice(colon)}`;
    }
  }
  if (Object.hasOwn(booleanDefaults, key)) {
    value = value.toLowerCase();
    if (value !== "yes" && value !== "no") throw new PublicDiagnostic(`unsupported option "${value}" for ${key}`);
  } else if (Object.hasOwn(choices, key)) {
    const allowed = choices[key]!;
    value = value.toLowerCase();
    if (allowed.includes("true")) value = value === "yes" ? "true" : value === "no" ? "false" : value;
    const canonical = allowed.find(item => item.toLowerCase() === value);
    if (!canonical) throw new PublicDiagnostic(`unsupported option "${value}" for ${key}`);
    value = canonical;
  } else if (Object.hasOwn(integerDefaults, key) || key === "connecttimeout" && value !== "none") {
    if (![...value].every(c => c >= "0" && c <= "9") || !Number.isSafeInteger(Number(value))) throw new PublicDiagnostic(`invalid value for ${key}: ${value}`);
    value = String(Number(value));
  }
  if (Object.hasOwn(algorithmDefaults, key)) {
    const supported = queries[algorithmQueries[key]!]!;
    const prefix = "+-^".includes(value[0]!) ? value[0] : undefined;
    const names = (prefix ? value.slice(1) : value).split(",");
    if (names.some(name => !name)) throw new PublicDiagnostic(`invalid algorithm list for ${key}`);
    if (prefix !== "-" && names.some(name => !supported.includes(name))) throw new PublicDiagnostic(`unsupported algorithm in ${key}: ${value}`);
    const defaults = algorithmDefaults[key]!.split(",");
    value = (prefix === "-" ? defaults.filter(name => !names.some(pattern => matchesSshPattern(name, pattern)))
      : prefix === "+" ? [...new Set([...defaults, ...names])]
      : prefix === "^" ? [...new Set([...names, ...defaults])] : names).join(",");
    if (!value) throw new PublicDiagnostic(`no algorithms remain for ${key}`);
  }
  if (!config.has(key)) config.set(key, [value]);
  else if (multiple.has(key) && !config.get(key)!.includes(value)) config.get(key)!.push(value);
  else if (key === "sendenv" || key === "setenv") config.get(key)!.push(value);
}

// OpenSSH's software/security-key names, independent of host crypto providers.
const plainKeys = ["ssh-ed25519", "sk-ssh-ed25519@openssh.com", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", "sk-ecdsa-sha2-nistp256@openssh.com", "ssh-dss", "ssh-rsa"];
const certificates = plainKeys.map(key => key.split("@")[0] + "-cert-v01@openssh.com");
const signatures = [...plainKeys.flatMap(key => key === "sk-ecdsa-sha2-nistp256@openssh.com" ? [key, "webauthn-sk-ecdsa-sha2-nistp256@openssh.com"] : [key]), "rsa-sha2-256", "rsa-sha2-512"];
const queries: Record<string, readonly string[]> = {
  cipher: ["3des-cbc", "aes128-cbc", "aes192-cbc", "aes256-cbc", "aes128-ctr", "aes192-ctr", "aes256-ctr", "aes128-gcm@openssh.com", "aes256-gcm@openssh.com", "chacha20-poly1305@openssh.com"],
  "cipher-auth": ["aes128-gcm@openssh.com", "aes256-gcm@openssh.com", "chacha20-poly1305@openssh.com"],
  mac: ["hmac-sha1", "hmac-sha1-96", "hmac-sha2-256", "hmac-sha2-512", "hmac-md5", "hmac-md5-96", "umac-64@openssh.com", "umac-128@openssh.com", "hmac-sha1-etm@openssh.com", "hmac-sha1-96-etm@openssh.com", "hmac-sha2-256-etm@openssh.com", "hmac-sha2-512-etm@openssh.com", "hmac-md5-etm@openssh.com", "hmac-md5-96-etm@openssh.com", "umac-64-etm@openssh.com", "umac-128-etm@openssh.com"],
  kex: ["diffie-hellman-group1-sha1", "diffie-hellman-group14-sha1", "diffie-hellman-group14-sha256", "diffie-hellman-group16-sha512", "diffie-hellman-group18-sha512", "diffie-hellman-group-exchange-sha1", "diffie-hellman-group-exchange-sha256", "ecdh-sha2-nistp256", "ecdh-sha2-nistp384", "ecdh-sha2-nistp521", "curve25519-sha256", "curve25519-sha256@libssh.org", "sntrup761x25519-sha512@openssh.com"],
  key: plainKeys.flatMap((key, i) => [key, certificates[i]!]), "key-plain": plainKeys, "key-cert": certificates,
  "key-sig": [...plainKeys.flatMap((key, i) => [key, certificates[i]!]), "rsa-sha2-256", "rsa-sha2-256-cert-v01@openssh.com", "rsa-sha2-512", "rsa-sha2-512-cert-v01@openssh.com"],
  sig: signatures, "protocol-version": ["2"], compression: ["none", "zlib@openssh.com", "zlib"],
};
const acceptedKeys = [...certificates.filter(key => !key.startsWith("ssh-dss") && !key.startsWith("ssh-rsa")), "rsa-sha2-512-cert-v01@openssh.com", "rsa-sha2-256-cert-v01@openssh.com", ...plainKeys.filter(key => key !== "ssh-dss" && key !== "ssh-rsa"), "rsa-sha2-512", "rsa-sha2-256"];
for (const key of ["hostkeyalgorithms", "hostbasedacceptedalgorithms", "pubkeyacceptedalgorithms"]) algorithmDefaults[key] = acceptedKeys.join(",");
algorithmDefaults.casignaturealgorithms = acceptedKeys.filter(key => !key.includes("-cert-")).join(",");
const algorithmQueries: Record<string, string> = {ciphers: "cipher", macs: "mac", kexalgorithms: "kex", hostkeyalgorithms: "key-sig", hostbasedacceptedalgorithms: "key-sig", pubkeyacceptedalgorithms: "key-sig", casignaturealgorithms: "sig"};

export function querySsh(name: string): string | undefined {
  const alias = name.toLowerCase();
  const key = Object.hasOwn(algorithmQueries, alias) ? algorithmQueries[alias]! : name;
  const result = name === "help" ? [...Object.keys(queries), "help"] : Object.hasOwn(queries, key) ? queries[key] : undefined;
  return result ? result.join("\n") + "\n" : undefined;
}

export async function resolveSshConfig(context: CommandContext, config: SshConfig, host: string, file: string | undefined, maxBytes: number): Promise<void> {
  const home = context.env.HOME || "/home/user";
  const localUser = context.env.USER || context.env.LOGNAME || "git";
  let remaining = maxBytes, files = 0;
  const path = (value: string, base: string) => {
    if (value.startsWith("~/")) return home + value.slice(1);
    return value.startsWith("/") ? value : `${base}/${value}`;
  };
  async function read(filePath: string, optional: boolean, depth: number, base: string, active = true): Promise<boolean> {
    context.signal.throwIfAborted();
    if (depth > 16 || ++files > 1024) throw new PublicDiagnostic("configuration includes exceed maximum depth or file count");
    let bytes: Uint8Array;
    try { bytes = await readFuseFile(context.fs, filePath, {...(remaining === Infinity ? {} : {maxBytes: remaining}), signal: context.signal}); }
    catch (error) {
      if (error instanceof FsError && error.code === "ENOENT" && optional) return active;
      if (error instanceof FsError && error.code === "EFBIG") throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
      throw error;
    }
    remaining -= bytes.byteLength;
    if (remaining < 0) throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
    let lineNumber = 0;
    for (const line of new TextDecoder().decode(bytes).split("\n")) {
      context.signal.throwIfAborted();
      lineNumber++;
      try {
        const entry = configLine(line);
        if (!entry) continue;
        const {key, values} = entry;
        if (key === "host") { active = matches(host.toLowerCase(), values.map(value => value.toLowerCase())); continue; }
        if (key === "match") {
          active = true;
          for (let i = 0; i < values.length; i++) {
            const criterion = values[i]!.toLowerCase();
            if (criterion === "all") { if (values.length !== 1) throw new PublicDiagnostic("Match all must appear alone"); continue; }
            const subjects: Record<string, string> = {host: config.get("hostname")?.[0] ?? host, originalhost: host, user: config.get("user")?.[0] ?? localUser, localuser: localUser};
            if (!Object.hasOwn(subjects, criterion)) throw new PublicDiagnostic(`unsupported Match criterion in sandbox: ${criterion}`);
            const pattern = values[++i];
            if (!pattern) throw new PublicDiagnostic(`missing Match ${criterion} pattern`);
            active = matches(subjects[criterion]!, pattern.split(",")) && active;
          }
          continue;
        }
        if (key === "include") {
          if (!active) continue;
          for (const value of values) {
            const absolute = path(value, base);
            let candidates = [""];
            for (const segment of absolute.split("/").filter(Boolean)) {
              const next: string[] = [];
              for (const parent of candidates) {
                if (!segment.includes("*") && !segment.includes("?")) { next.push(`${parent}/${segment}`); continue; }
                try {
                  for (const entry of await readFuseDirectory(context.fs, parent || "/", {signal: context.signal})) {
                    const name = new TextDecoder().decode(entry.name);
                    if (matchesSshPattern(name, segment)) next.push(`${parent}/${name}`);
                    if (next.length > 1024) throw new PublicDiagnostic("configuration includes exceed maximum file count");
                  }
                } catch (error) { if (!(error instanceof FsError && error.code === "ENOENT")) throw error; }
              }
              candidates = next;
            }
            for (const candidate of candidates.sort()) active = await read(candidate, true, depth + 1, base, active);
          }
          continue;
        }
        // Validate even inactive blocks, but do not let their values win.
        setSshOption(active ? config : new Map(), key, values);
      } catch (error) {
        context.signal.throwIfAborted();
        throw new PublicDiagnostic(`${filePath} line ${lineNumber}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return active;
  }
  if (file !== undefined) {
    if (file !== "none") await read(path(file, context.cwd), false, 0, `${home}/.ssh`);
  } else {
    await read(`${home}/.ssh/config`, true, 0, `${home}/.ssh`);
    await read("/etc/ssh/ssh_config", true, 0, "/etc/ssh");
  }
  for (const [key, value] of Object.entries({...booleanDefaults, ...integerDefaults, ...textDefaults, ...algorithmDefaults})) {
    if (value !== undefined && !config.has(key)) config.set(key, [value]);
  }
  for (const [key, values] of Object.entries(choices)) if (!config.has(key)) config.set(key, [values[0]!]);
  if (!config.has("user")) config.set("user", [localUser]);
  if (!config.has("hostname")) config.set("hostname", [host]);
  else {
    const hostname = config.get("hostname")![0]!;
    let expanded = "";
    for (let i = 0; i < hostname.length; i++) {
      if (hostname[i] !== "%") { expanded += hostname[i]; continue; }
      const token = hostname[++i];
      if (token !== "%" && token !== "h") throw new PublicDiagnostic(`unknown HostName token: %${token ?? ""}`);
      expanded += token === "h" ? host : "%";
    }
    config.set("hostname", [expanded]);
  }
  if (!config.has("identityfile")) config.set("identityfile", [`${home}/.ssh/id_ed25519`]);
  if (!config.has("userknownhostsfile")) config.set("userknownhostsfile", [`${home}/.ssh/known_hosts ${home}/.ssh/known_hosts2`]);
}
