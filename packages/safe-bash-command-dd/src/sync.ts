import { numberValue } from "./options.js";

const syncDdUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function evalSyncDd(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
  writeFileSync?: (filePath: string, bytes: Uint8Array) => boolean,
  inPipeline = false,
): string | undefined {
  try {
    const warnings: string[] = [];
    let input: string | undefined;
    let output: string | undefined;
    let status = "default";
    let blockSize: bigint | undefined;
    let ibs = 512n;
    let obs = 512n;
    let cbs = 0n;
    let skip = 0n;
    let seek = 0n;
    let count: bigint | undefined;
    let skipBytes = false;
    let seekBytes = false;
    let countBytes = false;
    const convert = new Set<string>();
    const iflags = new Set<string>();
    const oflags = new Set<string>();
    for (const arg of opArgs) {
      const eq = arg.indexOf("=");
      if (eq <= 0) return undefined;
      const k = arg.slice(0, eq);
      const v = arg.slice(eq + 1);
      if (k === "if") input = v;
      else if (k === "of") output = v;
      else if (k === "status") {
        for (const level of v.split(",")) {
          if (level !== "none" && level !== "noxfer" && level !== "progress") return undefined;
          status = level;
        }
      }
      else if (k === "bs") {
        const p = numberValue(v, warnings);
        if (p <= 0n) return undefined;
        blockSize = p;
      } else if (k === "ibs") {
        const p = numberValue(v, warnings);
        if (p <= 0n) return undefined;
        ibs = p;
      } else if (k === "obs") {
        const p = numberValue(v, warnings);
        if (p <= 0n) return undefined;
        obs = p;
      } else if (k === "cbs") {
        const p = numberValue(v, warnings);
        if (p <= 0n) return undefined;
        cbs = p;
      } else if (k === "skip" || k === "iseek") {
        const p = numberValue(v, warnings);
        if (p < 0n) return undefined;
        skip = p;
        skipBytes = v.includes("B");
      } else if (k === "seek" || k === "oseek") {
        const p = numberValue(v, warnings);
        if (p < 0n) return undefined;
        seek = p;
        seekBytes = v.includes("B");
      } else if (k === "count") {
        const p = numberValue(v, warnings);
        if (p < 0n) return undefined;
        count = p;
        countBytes = v.includes("B");
      } else if (k === "conv") {
        for (const item of v.split(",")) {
          if (
            item !== "ucase" && item !== "lcase" && item !== "swab" &&
            item !== "block" && item !== "unblock" && item !== "sync" &&
            item !== "notrunc"
          ) return undefined;
          convert.add(item);
        }
      } else if (k === "iflag") {
        for (const item of v.split(",")) {
          if (item !== "skip_bytes" && item !== "count_bytes" && item !== "fullblock") return undefined;
          iflags.add(item);
        }
      } else if (k === "oflag") {
        for (const item of v.split(",")) {
          if (item !== "seek_bytes") return undefined;
          oflags.add(item);
        }
      } else {
        return undefined;
      }
    }
    if (warnings.length > 0) return undefined;
    if (status !== "none") return undefined;
    if (output === undefined && seek > 0n) return undefined;
    if (output !== undefined && output !== "/dev/null" &&
      (convert.has("notrunc") || seek > 0n) && !readFileSync) return undefined;
    // Snapshot callbacks cannot preserve open/truncate/read order or file aliases.
    // Named copies need the main driver's retained handles, including notrunc.
    if (input !== undefined && output !== undefined) return undefined;
    if (blockSize !== undefined) {
      ibs = blockSize;
      obs = blockSize;
    }
    if (convert.has("ucase") && convert.has("lcase")) return undefined;
    if (convert.has("block") && convert.has("unblock")) return undefined;
    if ((convert.has("block") || convert.has("unblock")) && cbs <= 0n) return undefined;
    skipBytes ||= iflags.has("skip_bytes");
    seekBytes ||= oflags.has("seek_bytes");
    countBytes ||= iflags.has("count_bytes");
    const ibsNum = Number(ibs);
    const obsNum = Number(obs);
    const cbsNum = Number(cbs);
    if (!Number.isSafeInteger(ibsNum) || ibsNum <= 0 || !Number.isSafeInteger(obsNum) || obsNum <= 0) return undefined;
    if ((convert.has("block") || convert.has("unblock")) && (!Number.isSafeInteger(cbsNum) || cbsNum <= 0 || cbsNum > 4096)) return undefined;
    let sourceBytes = inBytes;
    if (input !== undefined) {
      if (input.endsWith("/") || /(?:^|\/)\.\.(?:\/|$)/.test(input)) return undefined;
      if (input === "/dev/null") {
        sourceBytes = new Uint8Array(0);
      } else if (input === "/dev/zero") {
        if (count === undefined) return undefined;
        const totalZeroBig = (skipBytes ? skip : skip * ibs) + (countBytes ? count : count * ibs);
        if (totalZeroBig > 16384n) return undefined;
        sourceBytes = new Uint8Array(Number(totalZeroBig));
      } else {
        if (!readFileSync) return undefined;
        sourceBytes = readFileSync(input);
      }
    }
    if (!sourceBytes || sourceBytes.byteLength > 16384) return undefined;
    const skipBytesBig = skipBytes ? skip : skip * ibs;
    const startOffset = skipBytesBig > BigInt(sourceBytes.byteLength) ? sourceBytes.byteLength : Number(skipBytesBig);
    let endOffset = sourceBytes.byteLength;
    if (count !== undefined) {
      const limitBig = skipBytesBig + (countBytes ? count : count * ibs);
      if (limitBig < BigInt(endOffset)) endOffset = Number(limitBig);
    }
    let slice: Uint8Array = sourceBytes.slice(startOffset, endOffset);
    if (convert.has("sync") && slice.byteLength > 0) {
      if (ibsNum > 16384) return undefined;
      const padByte = (convert.has("block") || convert.has("unblock")) ? 32 : 0;
      const blocks = Math.ceil(slice.byteLength / ibsNum);
      if (blocks * ibsNum > 16384) return undefined;
      const synced = new Uint8Array(blocks * ibsNum);
      if (padByte !== 0) synced.fill(padByte);
      for (let b = 0; b < blocks; b++) {
        const sub = slice.subarray(b * ibsNum, Math.min(slice.byteLength, (b + 1) * ibsNum));
        synced.set(sub, b * ibsNum);
      }
      slice = synced;
    }
    if (convert.has("swab")) {
      for (let i = 0; i + 1 < slice.byteLength; i += 2) {
        const tmp = slice[i]!;
        slice[i] = slice[i + 1]!;
        slice[i + 1] = tmp;
      }
    }
    if (convert.has("ucase")) {
      for (let i = 0; i < slice.byteLength; i++) {
        const b = slice[i]!;
        if (b >= 97 && b <= 122) slice[i] = b - 32;
      }
    } else if (convert.has("lcase")) {
      for (let i = 0; i < slice.byteLength; i++) {
        const b = slice[i]!;
        if (b >= 65 && b <= 90) slice[i] = b + 32;
      }
    }
    if (convert.has("block")) {
      const out: number[] = [];
      let col = 0;
      for (let i = 0; i < slice.byteLength; i++) {
        const b = slice[i]!;
        if (b === 10) {
          if (out.length + Math.max(0, cbsNum - col) > 16384) return undefined;
          while (col < cbsNum) { out.push(32); col++; }
          col = 0;
        } else {
          if (col < cbsNum) {
            if (out.length === 16384) return undefined;
            out.push(b);
          }
          col = Math.min(cbsNum + 1, col + 1);
        }
      }
      if (col > 0) {
        if (out.length + Math.max(0, cbsNum - col) > 16384) return undefined;
        while (col < cbsNum) { out.push(32); col++; }
      }
      slice = new Uint8Array(out);
    } else if (convert.has("unblock")) {
      const out: number[] = [];
      let col = 0;
      let spaces = 0;
      for (let i = 0; i < slice.byteLength; i++) {
        const b = slice[i]!;
        if (col === cbsNum) {
          if (out.length === 16384) return undefined;
          out.push(10);
          col = 0;
          spaces = 0;
        }
        col++;
        if (b === 32) {
          spaces++;
        } else {
          if (out.length + spaces + 1 > 16384) return undefined;
          while (spaces > 0) { out.push(32); spaces--; }
          out.push(b);
        }
      }
      if (col > 0) {
        if (out.length === 16384) return undefined;
        out.push(10);
      }
      slice = new Uint8Array(out);
    }
    if (output === "/dev/null") return "";
    if (output !== undefined) {
      if (output.endsWith("/") || /(?:^|\/)\.\.(?:\/|$)/.test(output)) return undefined;
      if (!writeFileSync) return undefined;
      const seekBytesBig = seekBytes ? seek : seek * obs;
      if (seekBytesBig > 65536n) return undefined;
      const seekOffset = Number(seekBytesBig);
      const existing = (convert.has("notrunc") || seekOffset > 0) ? (readFileSync?.(output) ?? new Uint8Array(0)) : new Uint8Array(0);
      const finalLen = convert.has("notrunc") ? Math.max(existing.byteLength, seekOffset + slice.byteLength) : seekOffset + slice.byteLength;
      if (finalLen > 16384) return undefined;
      const outBuf = new Uint8Array(finalLen);
      if (existing.byteLength > 0) {
        outBuf.set(existing.subarray(0, Math.min(existing.byteLength, finalLen)), 0);
      }
      outBuf.set(slice, seekOffset);
      if (!writeFileSync(output, outBuf)) return undefined;
      return "";
    }
    if (!inPipeline && slice.includes(0)) return undefined;
    return syncDdUtf8Decoder.decode(slice);
  } catch {
    return undefined;
  }
}
