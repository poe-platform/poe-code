import type { CommandFileSystemRequirement } from "safe-bash-contracts/command-requirements";

export const inputRequirements: readonly CommandFileSystemRequirement[] = [
  { id: "stdin", description: "Read standard input", operations: [] },
  { id: "file", description: "Read file operands", operations: ["open","read","release"] },
];

export const textOutputRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "output", description: "Write or truncate an output file", operations: [], anyOf: [["create","write","release"],["write"]], mutates: true },
];

export const pwdRequirements: readonly CommandFileSystemRequirement[] = [
  { id: "logical", description: "Print the logical working directory", operations: [] },
  { id: "physical", description: "Resolve the physical working directory (-P)", operations: ["lookup","readlink"] },
];

export const predicateRequirements: readonly CommandFileSystemRequirement[] = [
  { id: "expression", description: "Evaluate strings and integers", operations: [] },
  { id: "metadata", description: "Inspect file metadata", operations: ["getattr"] },
  { id: "access", description: "Inspect path access permissions", operations: ["access"] },
];
