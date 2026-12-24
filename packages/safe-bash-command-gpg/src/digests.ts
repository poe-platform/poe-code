import {FsError, readBytes, writeText, type CommandContext} from "safe-bash-contracts";
import {readFuseFileStream} from "safe-bash-contracts/filesystem";
import {RustHash, type ChecksumAlgorithm} from "safe-bash-checksum-engine/hash";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";
import {yieldTurn} from "safe-bash-contracts/yield";

export async function printDigests(context: CommandContext, args: string[], colons: boolean, maxBytes: number) {
  const [name, ...files] = args;
  if (name === undefined) {
    await writeText(context.stderr, "usage: gpg [options] --print-md algo [files]\n");
    return {exitCode: 2};
  }
  const algorithms: Partial<Record<string, [ChecksumAlgorithm, number, number?]>> = {
    md5: ["md5", 1], sha1: ["sha1", 2], ripemd160: ["ripemd160", 3],
    sha256: ["sha256", 8], sha384: ["sha384", 9], sha512: ["sha512", 10], sha224: ["sha224", 11],
    "sha3-224": ["sha3", 312, 224], "sha3-256": ["sha3", 313, 256],
    "sha3-384": ["sha3", 314, 384], "sha3-512": ["sha3", 315, 512],
    blake2b_512: ["blake2b", 318, 512], blake2b_384: ["blake2b", 319, 384],
    blake2b_256: ["blake2b", 320, 256], blake2b_160: ["blake2b", 321, 160],
    sm3: ["sm3", 326], sha512_256: ["sha512/256", 327], sha512_224: ["sha512/224", 328],
    crc32: ["crc32b", 302],
  };
  const selected = Object.hasOwn(algorithms, name.toLowerCase()) ? algorithms[name.toLowerCase()] : undefined;
  if (!selected) {
    await writeText(context.stderr, `gpg: invalid hash algorithm '${name}'\n`);
    return {exitCode: 2};
  }
  let exitCode = 0, total = 0;
  for (const file of files.length ? files : [undefined]) {
    const hash = new RustHash(selected[0], selected[2]);
    let hex: string;
    try {
      const source = file === undefined ? readBytes(context.stdin, context.signal)
        : readFuseFileStream(context.fs, file.startsWith("/") ? file : `${context.cwd}/${file}`, {signal: context.signal});
      let chunks = 0;
      for await (const chunk of source) {
        total += chunk.byteLength;
        if (total > maxBytes) throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
        context.signal.throwIfAborted();
        for (let offset = 0; offset < chunk.length; offset += 65536) {
          hash.update(chunk.subarray(offset, offset + 65536));
          if (chunk.length >= 65536) await yieldTurn(context.signal);
        }
        if (++chunks % 128 === 0) await yieldTurn(context.signal);
      }
      hex = Array.from(hash.digest(), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
    } catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError)) throw error;
      const message = error.code === "ENOENT" ? "No such file or directory" : error.code === "EISDIR" ? "Is a directory" : error.message;
      await writeText(context.stderr, `gpg: ${file}: ${message}\n`);
      exitCode = 2;
      continue;
    } finally {hash.destroy();}
    if (colons) {
      const label = Array.from(new TextEncoder().encode(file ?? ""), byte => byte <= 32 || byte > 127 || byte === 58 || byte === 37
        ? "%" + byte.toString(16).padStart(2, "0").toUpperCase() : String.fromCharCode(byte)).join("");
      await writeText(context.stdout, `${label}:${selected[1]}:${hex}:\n`);
      continue;
    }
    let output = file === undefined ? "" : `${file}: `;
    let indent = new TextEncoder().encode(output).length;
    if (indent > 40) {output += "\n"; indent = 0;}
    let column = indent;
    const group = hex.length === 32 ? 2 : hex.length === 40 ? 4 : 8;
    for (let offset = 0; offset < hex.length; offset += group) {
      if (offset) {
        if (column + group + (group === 8 ? 1 : 0) > 79) {
          output += "\n" + " ".repeat(indent);
          column = indent;
        } else {
          output += " ";
          column++;
        }
        if (group < 8 && offset === hex.length / 2) {output += " "; column++;}
      }
      output += hex.slice(offset, offset + group);
      column += group;
    }
    await writeText(context.stdout, output + "\n");
  }
  return {exitCode};
}
