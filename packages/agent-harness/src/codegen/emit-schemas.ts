import { mkdirFusePath, readFuseFile, writeFuseFile, renameFusePath, removeFusePath, realpathFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { posixPath as path } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { fileURLToPath, openDefaultFileSystem } from "#harness-platform";
import { toJsonSchema } from "toolcraft-schema";
import { hasOwnErrorCode } from "../error-codes.js";
import { extractSchema } from "../loader/extract-schema.js";
export interface RunHarnessCodegenOptions {
    fs?: FuseFileSystem;
    sourceFs?: FuseFileSystem;
    templateDirectory?: string;
    repoRoot?: string;
}
interface HarnessSchemaDocument {
    backupCreated: boolean;
    backupPath: string;
    created: boolean;
    outputPath: string;
    published: boolean;
    serialized: string;
    stagedPath: string;
}
type JsonValue = null | boolean | number | string | JsonValue[] | {
    [key: string]: JsonValue | undefined;
};
const draft202012SchemaId = "https://json-schema.org/draft/2020-12/schema";
const publicHarnessSchemaBaseUrl = "https://poe-platform.github.io/poe-code/schemas/harnesses";
export async function runHarnessCodegen(options: RunHarnessCodegenOptions = {}): Promise<void> {
    const fs = options.fs ?? await openDefaultFileSystem("/");
    let failed = false;
    try {
        const sourceFs = options.sourceFs ?? fs;
        const repoRoot = options.repoRoot ?? resolveRepoRoot();
        const outputDirectory = path.join(repoRoot, "docs", "schemas", "harnesses");
        await mkdirFusePath(fs, outputDirectory, { recursive: true });
        const documents: HarnessSchemaDocument[] = [];
        for (const template of await listBuiltinTemplateSchemaSources(sourceFs, options.templateDirectory)) {
            const ajsSource = await readFuseFile(sourceFs, template.ajsPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
            const schema = await extractSchema(ajsSource, template.ajsPath);
            if (schema === undefined) {
                throw new Error(`Built-in harness template ${template.kind} does not export a schema.`);
            }
            const fileName = `${template.kind}.schema.json`;
            const document = {
                $schema: draft202012SchemaId,
                $id: `${publicHarnessSchemaBaseUrl}/${fileName}`,
                ...toJsonSchema(schema)
            };
            const outputPath = path.join(outputDirectory, fileName);
            const backupPath = path.join(outputDirectory, `.${fileName}.${crypto.randomUUID()}.bak`);
            const stagedPath = path.join(outputDirectory, `.${fileName}.${crypto.randomUUID()}.tmp`);
            await assertSafeSchemaOutput(repoRoot, outputPath, fs);
            await assertSafeSchemaOutput(repoRoot, backupPath, fs);
            await assertSafeSchemaOutput(repoRoot, stagedPath, fs);
            documents.push({
                backupCreated: false,
                backupPath,
                created: false,
                outputPath,
                published: false,
                stagedPath,
                serialized: serializeJsonDocument(document)
            });
        }
        try {
            for (const document of documents) {
                try {
                    await writeFuseFile(fs, document.stagedPath, new TextEncoder().encode(document.serialized), {
                        flag: "wx"
                    });
                    document.created = true;
                }
                catch (error) {
                    if (!isAlreadyExistsError(error)) {
                        await unlinkIfExists(document.stagedPath, fs).catch(() => undefined);
                    }
                    throw error;
                }
            }
            for (const document of documents) {
                await moveExistingSchemaAside(document, fs);
                await renameFusePath(fs, document.stagedPath, document.outputPath);
                document.created = false;
                document.published = true;
            }
            await cleanupSchemaBackups(documents, fs);
        }
        catch (error) {
            await rollbackPublishedSchemas(documents, fs).catch(() => undefined);
            await cleanupStagedSchemas(documents, fs).catch(() => undefined);
            throw error;
        }
    }
    catch (error) {
        failed = true;
        throw error;
    }
    finally {
        if (!options.fs)
            await fs.destroy().catch(error => { if (!failed)
                throw error; });
    }
}
async function moveExistingSchemaAside(document: HarnessSchemaDocument, fs: FuseFileSystem): Promise<void> {
    try {
        await renameFusePath(fs, document.outputPath, document.backupPath);
        document.backupCreated = true;
    }
    catch (error) {
        if (!isMissingPathError(error)) {
            throw error;
        }
    }
}
async function cleanupSchemaBackups(documents: HarnessSchemaDocument[], fs: FuseFileSystem): Promise<void> {
    await Promise.all(documents
        .filter((document) => document.backupCreated)
        .map(async (document) => {
        await unlinkIfExists(document.backupPath, fs);
        document.backupCreated = false;
    })).catch(() => undefined);
}
async function rollbackPublishedSchemas(documents: HarnessSchemaDocument[], fs: FuseFileSystem): Promise<void> {
    for (const document of [...documents].reverse()) {
        if (document.published) {
            await unlinkIfExists(document.outputPath, fs).catch(() => undefined);
            document.published = false;
        }
        if (document.backupCreated) {
            await renameFusePath(fs, document.backupPath, document.outputPath).catch(() => undefined);
            document.backupCreated = false;
        }
    }
}
async function cleanupStagedSchemas(documents: HarnessSchemaDocument[], fs: FuseFileSystem): Promise<void> {
    await Promise.all(documents
        .filter((document) => document.created)
        .map((document) => unlinkIfExists(document.stagedPath, fs)));
}
async function unlinkIfExists(pathToRemove: string, fs: FuseFileSystem): Promise<void> {
    try {
        await removeFusePath(fs, pathToRemove);
    }
    catch (error) {
        if (!isMissingPathError(error)) {
            throw error;
        }
    }
}
async function assertSafeSchemaOutput(repoRoot: string, outputPath: string, fs: FuseFileSystem): Promise<void> {
    let existingPath = outputPath;
    let canonicalOutputPath: string;
    while (true) {
        try {
            canonicalOutputPath = await realpathFusePath(fs, existingPath);
            break;
        }
        catch (error) {
            if (!isMissingPathError(error)) {
                throw error;
            }
            const parentPath = path.dirname(existingPath);
            if (parentPath === existingPath) {
                throw error;
            }
            existingPath = parentPath;
        }
    }
    const canonicalRepoRoot = await realpathFusePath(fs, repoRoot);
    const relativeOutputPath = path.relative(canonicalRepoRoot, canonicalOutputPath);
    if (relativeOutputPath === ".." ||
        relativeOutputPath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeOutputPath)) {
        throw new Error("Generated schema output must remain inside the repository.");
    }
}
function isMissingPathError(error: unknown): error is NodeJS.ErrnoException {
    return hasOwnErrorCode(error, "ENOENT");
}
function isAlreadyExistsError(error: unknown): error is NodeJS.ErrnoException {
    return hasOwnErrorCode(error, "EEXIST");
}
function resolveRepoRoot(): string {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
}
async function listBuiltinTemplateSchemaSources(fs: FuseFileSystem, directory?: string): Promise<Array<{
    ajsPath: string;
    kind: string;
}>> {
    const templateDirectory = directory ?? fileURLToPath(new URL("../templates/", import.meta.url));
    const entries = await readFuseDirectory(fs, templateDirectory);
    return entries
        .filter((entry) => entry.type === "directory")
        .map(entry => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name))
        .map((name) => ({
        kind: name,
        ajsPath: path.join(templateDirectory, name, `${name}.ajs`)
    }))
        .sort((left, right) => left.kind.localeCompare(right.kind));
}
function serializeJsonDocument(value: unknown): string {
    return `${JSON.stringify(sortJsonValue(value), null, 2)}\n`;
}
function sortJsonValue(value: unknown): JsonValue {
    if (Array.isArray(value)) {
        return value.map((item) => sortJsonValue(item));
    }
    if (isRecord(value)) {
        return Object.fromEntries(Object.entries(value)
            .sort(compareJsonKeys)
            .map(([key, nestedValue]) => [key, sortJsonValue(nestedValue)]));
    }
    if (value === null ||
        typeof value === "boolean" ||
        typeof value === "number" ||
        typeof value === "string") {
        return value;
    }
    return JSON.parse(JSON.stringify(value)) as JsonValue;
}
const jsonKeyOrder = [
    "$schema",
    "$id",
    "title",
    "description",
    "type",
    "const",
    "default",
    "enum",
    "minimum",
    "exclusiveMinimum",
    "minLength",
    "minItems",
    "items",
    "properties",
    "required",
    "additionalProperties",
    "anyOf",
    "oneOf"
] as const;
function compareJsonKeys([left]: [
    string,
    unknown
], [right]: [
    string,
    unknown
]): number {
    const leftIndex = jsonKeyOrder.indexOf(left as (typeof jsonKeyOrder)[number]);
    const rightIndex = jsonKeyOrder.indexOf(right as (typeof jsonKeyOrder)[number]);
    if (leftIndex !== -1 || rightIndex !== -1) {
        if (leftIndex === -1) {
            return 1;
        }
        if (rightIndex === -1) {
            return -1;
        }
        return leftIndex - rightIndex;
    }
    return left.localeCompare(right);
}
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}
