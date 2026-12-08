import { validateArchiveNamespace } from "./archive-namespace.js";
import { compareInventoryNames } from "./pack-inventory.js";
import { resolvePath, resolveFusePath, toByteSource, type FuseFileSystem, type FuseEntry, type FuseAncestorBinding } from "@poe-code/safe-fs/core";
import { archiveSettings, CancellationError, ResourceLimitError, InvalidContainerError, type ArchiveContext } from "./archive.js";
import { readDocumentArchive } from "./admission.js";
import { validateDocxInvocation } from "./invocation.js";
import { asciiKey } from "./part-uri.js";
import { displayXml } from "./xml-display.js";
import { isXmlContentType, parseDocumentXmlAsync } from "./package-xml.js";
import { PublicationError } from "./publication.js";
import type { DocxOperationArguments } from "./operation-types.js";

export interface ArchiveExtractionData {
  readonly outputDir: string;
  readonly complete: boolean;
  readonly possiblePartialOutput: boolean;
  readonly entries: readonly { readonly path: string; readonly bytes: number; readonly sha256: string; readonly published: boolean }[];
  readonly manifestPublished: boolean;
}
export class ArchiveExtractionError extends Error {
  readonly code: "cancelled" | "limit-exceeded" | "conflict" | "unsupported-publication";
  constructor(cause: unknown, readonly data: ArchiveExtractionData, cancelled = false) {
    super(data.possiblePartialOutput ? "Archive extraction failed; partial new output may remain." : "Archive extraction destination refused.", { cause });
    this.code = cancelled ? "cancelled" : cause instanceof ResourceLimitError ? "limit-exceeded" : cause instanceof PublicationError && cause.code === "conflict" ? "conflict" : "unsupported-publication";
  }
}

/** Extracts inert bytes into a new explicit VFS tree; never removes user resources. */
export async function extractDocumentArchive(
  input: Uint8Array,
  options: DocxOperationArguments<"extract">,
  context: ArchiveContext & { readonly filesystem: FuseFileSystem }
): Promise<ArchiveExtractionData> {
  const host = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: "extract", inputs: ["-"], options }, host.budget);
  const admitted = invocation.options as DocxOperationArguments<"extract">;
  const settings = archiveSettings({ ...context, budget: host.budget.lower(Object.fromEntries((admitted.limit ?? []).map(limit => [limit.name, limit.value]))) });
  const { budget, signal } = settings;
  if (!admitted.outputDir?.startsWith("/")) throw new InvalidContainerError("Extraction requires an absolute VFS destination.");
  const outputDir = resolvePath("/", admitted.outputDir), fs = context.filesystem;
  const archive = await readDocumentArchive(input, settings);
  validateArchiveNamespace(archive.members, budget);
  const files: { path: string; bytes: Uint8Array; sha256: string; published: boolean }[] = [];
  for (const member of archive.members) {
    if (member.directory || admitted.selection === "media-only" && !asciiKey(member.name).startsWith("word/media/")) continue;
    let bytes = member.bytes;
    if (admitted.pretty && (asciiKey(member.name) === "[content_types].xml" || isXmlContentType(archive.package.getPart("/" + member.name).content_type))) {
      const parsed = await parseDocumentXmlAsync(bytes, {}, budget);
      bytes = new TextEncoder().encode(displayXml(parsed.root, budget, true));
      budget.charge("retainedBytes", bytes.length);
    }
    budget.charge("work", bytes.length);
    budget.charge("retainedBytes", bytes.length + 128);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
    files.push({ path: member.name, bytes, sha256: [...digest].map(b => b.toString(16).padStart(2, "0")).join(""), published: false });
  }
  const directories = archive.members.filter(m => m.directory && (admitted.selection !== "media-only" || asciiKey(m.name).startsWith("word/media/"))).map(m => m.name.slice(0, -1));
  const manifest = { version: 1, kind: archive.kind, dialect: archive.dialect, selection: admitted.selection ?? "all", pretty: admitted.pretty ?? false,
    directories, entries: files.map(f => ({ part: f.path === "[Content_Types].xml" ? f.path : "/" + f.path, path: f.path, contentType: f.path === "[Content_Types].xml" ? "application/xml" : archive.package.getPart("/" + f.path).content_type, bytes: f.bytes.length, sha256: f.sha256 })).sort((a, b) => compareInventoryNames(a.part, b.part)) };
  const manifestText = JSON.stringify(manifest);
  budget.check("serializedOutput", new TextEncoder().encode(manifestText).length);
  budget.charge("retainedBytes", manifestText.length * 4);
  const manifestBytes = new TextEncoder().encode(manifestText);
  let possiblePartialOutput = false, manifestPublished = false;
  const data = (complete: boolean): ArchiveExtractionData => ({ outputDir, complete, possiblePartialOutput: !complete && possiblePartialOutput,
    entries: files.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: f.sha256, published: f.published })), manifestPublished });
  const failureMessage = "Archive extraction failed; partial new output may remain.";
  const receipt = JSON.stringify({ version: 1, operation: "extract", ok: false, data: data(false), affected: 0, locations: [], warnings: [],
    errors: [{ code: "unsupported-publication", message: failureMessage }] });
  const receiptSize = new TextEncoder().encode(receipt).length + 1;
  budget.check("serializedOutput", receiptSize);
  budget.check("diagnosticBytes", new TextEncoder().encode(`docx: unsupported-publication: ${failureMessage}\n`).length);
  budget.charge("retainedBytes", receiptSize * 12);
  budget.charge("work", receiptSize * 12);
  const parents = new Map<string, {entry:FuseEntry;ancestors:readonly FuseAncestorBinding[]}>();
  const cleanups:(()=>Promise<void>)[]=[];
  let extractionFailure:ArchiveExtractionError|undefined;
  try {
    if(!fs.mkdir||!fs.publish)throw new Error('Destination lacks exclusive native publication.');
    const outer=outputDir.slice(0,outputDir.lastIndexOf('/'))||'/';
    const root=await resolveFusePath(fs,outer,{signal,followFinal:false});cleanups.push(()=>root.forget());
    if(root.attr.type!=='directory'||new TextDecoder('utf-8',{fatal:true}).decode(root.canonicalPath.bytes())!==outer)throw new Error('Destination directory aliases are not supported.');
    await fs.access(root.ino,3,{signal});
    parents.set(outer,{entry:root,ancestors:root.ancestors});
    const createDirectory=async(path:string,parentPath:string)=>{
      const parent=parents.get(parentPath)!,name=new TextEncoder().encode(path.slice(parentPath==='/'?1:parentPath.length+1));
      const created=await fs.mkdir!(parent.entry.ino,name,0o700,{expected:null,ancestors:parent.ancestors,signal});
      cleanups.push(()=>fs.forget(created.ino,1));
      parents.set(path,{entry:created,ancestors:[...parent.ancestors,{parent:parent.entry.ino,name,ino:created.ino}]});
    };
    const name=new TextEncoder().encode(outputDir.slice(outer==='/'?1:outer.length+1));
    try {const existing=await fs.lookup(root.ino,name,{signal});await fs.forget(existing.ino,1);throw new PublicationError('conflict','Destination already exists.');}
    catch(error){signal.throwIfAborted();if(!error||typeof error!=='object'||!('code'in error)||error.code!=='ENOENT')throw error;}
    possiblePartialOutput=true;
    await createDirectory(outputDir,outer);
    const prepareParents=async(segments:readonly string[]):Promise<string>=>{
      let parentPath=outputDir;
      for(const segment of segments){const ancestor=parentPath;parentPath+='/'+segment;if(!parents.has(parentPath))await createDirectory(parentPath,ancestor);}
      return parentPath;
    };
    for (const directory of directories) {
      await budget.checkpoint(1);
      await prepareParents(directory.split("/"));
    }
    for (const file of [...files, { path: "manifest.json", bytes: manifestBytes, published: false }]) {
      await budget.checkpoint(file.bytes.length + 1);
      const parentPath = await prepareParents(file.path.split("/").slice(0, -1));
      const parent=parents.get(parentPath)!,name=new TextEncoder().encode(file.path.split('/').at(-1)!);
      const receipt=await fs.publish!(parent.entry.ino,name,toByteSource(file.bytes),{expected:null,ancestors:parent.ancestors,signal});
      file.published = true;
      if (file.path === "manifest.json") manifestPublished = true;
      await fs.forget(receipt.ino,1);
    }
    signal.throwIfAborted();
    return data(true);
  } catch (error) {
    extractionFailure=new ArchiveExtractionError(error, data(false), signal.aborted || error instanceof CancellationError);
    throw extractionFailure;
  } finally {
    await Promise.allSettled(cleanups.reverse().map(close=>close())).then(results=>{
      const errors=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
      if(errors.length)throw new ArchiveExtractionError(new AggregateError([...(extractionFailure?[extractionFailure]:[]),...errors],'Archive extraction cleanup failed'),data(false),signal.aborted);
    });
  }
}
