import {statFusePath,readFuseFileStream,resolvePath} from "@poe-code/safe-fs/core";
import type { ArchiveContext } from "safe-bash-docx-engine/archive";
import { SourceError, type DocxInvocation } from "./command.js";
import { createDocument, type DocumentCreateOptions } from "safe-bash-docx-engine/create";
import type { DocxInspectionCommandRequest } from "./inspection-command.js";
import type { DocumentIo } from "safe-bash-docx-engine/io";
import { type PublicationInput } from "safe-bash-docx-engine/publication";
import { asPermissionError } from "safe-bash-docx-engine/io-errors";

export async function executeCreateCommand(invocation: DocxInvocation, request: DocxInspectionCommandRequest, context: ArchiveContext, io: DocumentIo): Promise<Uint8Array> {
  const options = invocation.options;
  const file = invocation.sources?.find(source => source.argument === "template")?.path;
  let template: Uint8Array | undefined, input: PublicationInput | undefined;
  if (file !== undefined) {
    try {
      if (file !== "-") {
        const path = resolvePath(request.cwd, file);
        input = { path, stat: await statFusePath(request.filesystem, path, { signal: request.signal, followFinal: false }) };
      }
      template = await io.readBytes({ open(signal) {
        if (file === "-") return request.stdin;
        const path = resolvePath(request.cwd, file);
        return readFuseFileStream(request.filesystem,path,{signal});
      } });
    } catch (error) {
      request.signal.throwIfAborted();
      if (error && typeof error === "object" && "code" in error && ["limit-exceeded", "cancelled"].includes(String(error.code))) throw error;
      throw asPermissionError(error) ?? new SourceError(error);
    }
  }
  const creation: DocumentCreateOptions = {
    ...(template === undefined ? {} : { template }),
    ...Object.fromEntries(["kind", "dialect", "content", "timestamp", "author"].filter(key => options[key] !== undefined).map(key => [key, options[key]]))
  };
  const output = typeof options.output === "string" ? options.output === "-" ? "-" : resolvePath(request.cwd, options.output) : undefined;
  const data = await createDocument(creation, { ...(input ? { input } : {}), ...(output === undefined ? {} : { output }),
    ...(options.force === undefined ? {} : { force: options.force as boolean }),
    ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun as boolean }),
    ...(options.json === undefined ? {} : { json: options.json as boolean })
  }, { ...context, encoding: { order: "name", compression: "deflate" }, filesystem: request.filesystem, stdout: request.stdout });
  if (output === "-" && !data.dryRun) return new Uint8Array();
  return new TextEncoder().encode(options.json ? JSON.stringify({ version: 1, operation: "create", ok: true, data, warnings: [], errors: [], affected: 1, locations: [] }) + "\n" : `docx create: ${data.dryRun ? "dry-run; " : ""}1 document created\n`);
}
