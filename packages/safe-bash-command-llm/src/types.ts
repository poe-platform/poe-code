import type { LlmFragmentLoader } from "./fragment-loaders.js";
import type { LlmRegisteredTool, LlmToolLoader } from "./tool-registry.js";
import type { ByteSource, CommandContext, CommandDefinition, CommandResult } from "safe-bash-contracts";
import type { LlmService } from "./service.js";
import type { LlmTemplateLoader } from "./templates.js";
import type {LlmCollectionCommands} from './collections-command-types.js';
export type LlmOption = string | number | boolean | null | readonly LlmOption[] | { readonly [key: string]: LlmOption };
export type LlmCapability = "messages" | "schema" | "tools" | "embed" | "embed-binary" | "embed-mixed";
/** Declarative tools only. Execution and retention belong to the caller. */
export interface LlmTool {
  readonly name: string;
  readonly description?: string | null;
  readonly inputSchema: Readonly<Record<string, LlmOption>>;
}
export interface LlmToolCall {
  readonly id?: string;
  readonly name: string;
  readonly arguments: LlmOption;
}
/** Caller-owned messages for one request. Tool results use toolCallId; only
 * assistant messages may carry toolCalls. Tool output content can be a source. */
export interface LlmMessage<Content = string, Attachment = LlmAttachment> {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: Content;
  readonly attachments?: readonly Attachment[];
  readonly toolCalls?: readonly LlmToolCall[];
  readonly toolCallId?: string;
}
export interface LlmResponseMetadata {
  readonly toolCalls?: readonly LlmToolCall[];
  readonly usage?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}
export interface LlmProvider {
  readonly name: string;
  readonly models: readonly LlmModel[];
  complete(request: LlmRequest): AsyncIterable<string | Uint8Array, LlmResponseMetadata | void>;
  completeSources?(request: LlmSourceRequest): AsyncIterable<string | Uint8Array, LlmResponseMetadata | void>;
  embed?(request: LlmEmbeddingRequest): Promise<LlmEmbeddingResponse>;
  embedSources?(request: LlmEmbeddingSourceRequest): Promise<LlmEmbeddingResponse>;
}
export interface LlmModelOption {
  readonly description?: string;
  readonly type: "number" | "integer" | "boolean" | "string" | "object" | "array";
  readonly minimum?: number;
  readonly maximum?: number;
  readonly nullable?: boolean;
}
export interface LlmModel {
  /** False forces complete-response output even when a caller requests streaming. */
  readonly canStream?: boolean;
  /** Optional reference display text, independent of transport/provider identity. */
  readonly displayName?: string;
  /** Paired async definition. Omitted fields inherit the sync metadata; IDs and
   * aliases are shared. The provider receives request.async for dispatch. */
  readonly asyncModel?: Partial<Omit<LlmModel, "id" | "aliases" | "asyncModel">>;
  /** Maximum inputs accepted in one embedding request for this model. */
  readonly embeddingBatchSize?: number;
  /** Source input support for this model; otherwise inferred from the provider hook. */
  readonly inputSources?: boolean;
  /** Provider accepts HTTP(S) attachment references without materializing their payloads. */
  readonly attachmentUrls?: boolean;
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly attachmentTypes?: readonly string[];
  readonly outputType?: string;
  readonly options?: Readonly<Record<string, LlmModelOption>>;
  readonly capabilities?: readonly LlmCapability[];
}
export interface LlmEmbeddingRequest {
  readonly model: string;
  readonly inputs: readonly string[];
  readonly options: Readonly<Record<string, LlmOption>>;
  readonly signal: AbortSignal;
  readonly key?: string | undefined;
}
/** UTF-8 text (or explicitly binary) inputs borrowed until the request settles. */
export interface LlmEmbeddingSourceRequest extends Omit<LlmEmbeddingRequest, "inputs"> {
  readonly binary?: boolean;
  /** Per-input kinds, mutually exclusive with binary; requires embed-mixed admission. */
  readonly inputTypes?: readonly ("text" | "binary")[];
  readonly inputs: readonly LlmInputSource[];
}
export interface LlmEmbeddingResponse extends LlmResponseMetadata {
  readonly model: string;
  readonly vectors: readonly (readonly number[])[];
}
export type LlmAttachment = { readonly mimeType: string; readonly id?: string } & (
  { readonly bytes: Uint8Array; readonly url?: never } | { readonly url: string; readonly bytes?: never }
);
export type LlmSourceAttachment = { readonly mimeType: string; readonly id?: string } & (
  { readonly source: LlmInputSource; readonly url?: never } | { readonly url: string; readonly source?: never }
);
export interface LlmRequest {
  /** Select the registered async model definition before request admission. */
  readonly async?: boolean;
  tools?: readonly LlmTool[];
  model: string;
  prompt: string;
  system?: string;
  messages?: readonly LlmMessage[];
  schema?: Readonly<Record<string, unknown>>;
  attachments: readonly LlmAttachment[];
  options: Readonly<Record<string, LlmOption>>;
  signal: AbortSignal;
  stream?: boolean | undefined;
  key?: string | undefined;
}
export interface LlmLimits {
  readonly maxConfigurationBytes?: number;
  readonly maxInputBytes: number;
  /** Maximum aggregate materialized input bytes; streamed sources use maxInputBytes. */
  readonly maxBufferedInputBytes?: number;
  readonly maxOutputBytes: number;
}
export type LlmPackageManager = (request: {readonly context: CommandContext; readonly args: readonly string[]}) => Promise<CommandResult>;

export interface LlmCommandsOptions {
  /** Host-owned plugin subcommands, invoked with the group name removed. */
  readonly commands?: readonly CommandDefinition[];
  readonly loaderProvider?: import('./loader-provider.js').LlmLoaderProvider;
  readonly managePackages?: LlmPackageManager;
  /** Opt in to collections, embed-multi, similar, and stored embeddings. Disabled when omitted or false. */
  readonly collections?: LlmCollectionCommands | false;
  readonly limits?: Partial<LlmLimits>;
  readonly service?: LlmService;
  readonly providers?: readonly LlmProvider[];
  /** Discover additional generation providers once per invocation for model listing,
   * selection and inference. Local settings and embedding commands use static providers. */
  readonly loadProviders?: (signal: AbortSignal) => Promise<readonly LlmProvider[]>;
  readonly defaultModel?: string;
  readonly replace?: boolean;
  readonly fragmentLoaders?: ReadonlyMap<string, LlmFragmentLoader>;
  readonly tools?: ReadonlyMap<string, LlmRegisteredTool>;
  readonly loadTools?: LlmToolLoader;
  readonly templateLoaders?: ReadonlyMap<string, LlmTemplateLoader>;
  readonly maxRemoteTemplateBytes?: number;
}

/** A caller-owned input lease. Disposal must release resources independently of pending reads. */
export interface LlmInputSource {
  readonly bytes: ByteSource;
  dispose(): Promise<void>;
}
/** Control data is borrowed; callers keep options/schema stable until sources are disposed. */
export interface LlmSourceRequest extends Omit<LlmRequest, "prompt" | "system" | "messages" | "attachments"> {
  readonly prompt: LlmInputSource;
  readonly system?: LlmInputSource;
  readonly messages?: readonly LlmMessage<LlmInputSource, LlmSourceAttachment>[];
  readonly attachments: readonly LlmSourceAttachment[];
}
