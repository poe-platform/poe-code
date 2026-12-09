// Document
export {
  parseSuperintendentDoc,
  resolveSuperintendentDoc,
  superintendentBaseDocumentSchema,
  superintendentBaseDocumentSchemaId,
  superintendentDocumentSchema,
  superintendentDocumentSchemaId
} from "./document/parse.js";
export { updateStatus, transitionState, incrementRound } from "./document/write.js";
export { parseTaskBoard, hasTaskBoard } from "./document/tasks.js";
export type {
  ResolvedSuperintendentDoc,
  SuperintendentDoc,
  SuperintendentFrontmatter,
  StatusBlock,
  TaskBoard,
  TaskItem
} from "./document/parse.js";

// Runtime
export { runLoop } from "./runtime/loop.js";
export { runSuperintendentSequence } from "./runtime/sequence.js";
export type {
  SuperintendentSequenceOptions,
  SuperintendentSequenceResult
} from "./runtime/sequence.js";
export { runBuilder } from "./runtime/run-builder.js";
export { runInspector, runAllInspectors } from "./runtime/run-inspector.js";
export { resolveTemplate } from "./runtime/templates.js";
export type {
  LoopCallbacks,
  RunLoopOptions,
  AgentRunInput,
  AgentRunResult
} from "./runtime/loop.js";
export type { BuilderResult, InspectorResult, TemplateContext } from "./runtime/types.js";

// State
export { createLoopState, applyTransition, isComplete } from "./state/machine.js";

// Commands (for composition)
export { superintendentGroup } from "./commands/index.js";

// Config
export { superintendentConfigScope } from "./config-scope.js";

export type { SuperintendentCommandRuntime } from "./filesystem.js";
export { createInstallCommand } from "./commands/install.js";
export { createPlanPathCommand } from "./commands/plan-path.js";
export { createRunCommand, createRunMcpCommand } from "./commands/run.js";
export { createCompleteCommand } from "./commands/complete.js";
export {
  createValidateCommand,
  createSuperintendentMcpGroup
} from "./commands/superintendent-group.js";
export { createBuilderRunCommand, createBuilderGroup } from "./commands/builder-group.js";
export {
  createInspectorListCommand,
  createInspectorRunCommand,
  createInspectorGroup
} from "./commands/inspector-group.js";
