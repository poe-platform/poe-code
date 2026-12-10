
import { describe, expect, it } from "vitest";
import { deepMergeDocuments } from "./merge.js";
import {
  parseRunner,
  parseRuntime,
  runtimeConfigScope
} from "./runtime.js";
import { resolveScope } from "./resolve.js";

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => T | Promise<T>
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

describe("runtime config", () => {
  it("defaults to the host runtime", () => {
    expect(parseRuntime(undefined)).toEqual({
      type: "host",
    });
  });

  it("rejects invalid runtime values", () => {
    expect(() => parseRuntime(null)).toThrow("runtime: expected an object.");
    expect(() => parseRuntime("docker")).toThrow("runtime: expected an object.");
    expect(() => parseRuntime({ type: "container" })).toThrow('runtime.type: expected "host".');
  });

  it("defaults runner scope values when runtime scope is absent", () => {
    expect(resolveScope(runtimeConfigScope.schema, undefined, {}).runner).toEqual({
      detach: false,
      upload_max_file_mb: 100,
      download_conflict: "refuse",
      sync: "both",
      workspace: {
        exclude: [".git", "node_modules", "dist", ".turbo", ".next", ".poe-code/state.json"]
      }
    });
  });

  it("returns independent nested runner defaults", () => {
    const first = resolveScope(runtimeConfigScope.schema, undefined, {}).runner;
    first.workspace?.exclude?.push("secret.txt");

    expect(
      resolveScope(runtimeConfigScope.schema, undefined, {}).runner.workspace?.exclude
    ).not.toContain("secret.txt");
  });

  it("parses runner scope fields", () => {
    expect(
      parseRunner({
        detach: true,
        upload_max_file_mb: 250,
        download_conflict: "overwrite",
        sync: "upload",
        workspace: {
          exclude: ["coverage", "tmp"]
        }
      })
    ).toEqual({
      detach: true,
      upload_max_file_mb: 250,
      download_conflict: "overwrite",
      sync: "upload",
      workspace: {
        exclude: ["coverage", "tmp"]
      }
    });
  });

  it("applies runner defaults for omitted nested fields", () => {
    expect(parseRunner({})).toEqual({
      detach: false,
      upload_max_file_mb: 100,
      download_conflict: "refuse",
      sync: "both",
      workspace: {
        exclude: [".git", "node_modules", "dist", ".turbo", ".next", ".poe-code/state.json"]
      }
    });

    expect(parseRunner({ workspace: {} })).toEqual({
      detach: false,
      upload_max_file_mb: 100,
      download_conflict: "refuse",
      sync: "both",
      workspace: {
        exclude: [".git", "node_modules", "dist", ".turbo", ".next", ".poe-code/state.json"]
      }
    });
  });

  it("ignores inherited runner fields", async () => {
    await withObjectPrototypeProperties(
      {
        detach: true,
        upload_max_file_mb: 1,
        download_conflict: "overwrite",
        sync: "none",
        workspace: {
          exclude: ["polluted-workspace"]
        },
        exclude: ["polluted-exclude"]
      },
      () => {
        expect(parseRunner({})).toEqual({
          detach: false,
          upload_max_file_mb: 100,
          download_conflict: "refuse",
          sync: "both",
          workspace: {
            exclude: [".git", "node_modules", "dist", ".turbo", ".next", ".poe-code/state.json"]
          }
        });

        expect(parseRunner({ workspace: {} })).toEqual({
          detach: false,
          upload_max_file_mb: 100,
          download_conflict: "refuse",
          sync: "both",
          workspace: {
            exclude: [".git", "node_modules", "dist", ".turbo", ".next", ".poe-code/state.json"]
          }
        });
      }
    );
  });

  it("parses runner scope through the runtime schema", () => {
    expect(
      resolveScope(
        runtimeConfigScope.schema,
        {
          runner: JSON.stringify({
            detach: true,
            upload_max_file_mb: 1,
            download_conflict: "overwrite",
            sync: "none",
            workspace: { exclude: [] }
          })
        },
        {}
      ).runner
    ).toEqual({
      detach: true,
      upload_max_file_mb: 1,
      download_conflict: "overwrite",
      sync: "none",
      workspace: {
        exclude: []
      }
    });
  });

  it("rejects invalid runner scope values", () => {
    expect(() => parseRunner(null)).toThrow("runner: expected an object.");
    expect(() => parseRunner({ detach: "yes" })).toThrow("runner.detach: expected a boolean.");
    expect(() => parseRunner({ upload_max_file_mb: Number.POSITIVE_INFINITY })).toThrow(
      "runner.upload_max_file_mb: expected a finite number."
    );
    expect(() => parseRunner({ upload_max_file_mb: 0 })).toThrow(
      "runner.upload_max_file_mb: expected a positive finite number."
    );
    expect(() => parseRunner({ download_conflict: "merge" })).toThrow(
      'runner.download_conflict: expected "refuse" or "overwrite".'
    );
    expect(() => parseRunner({ sync: "download" })).toThrow(
      'runner.sync: expected "both", "upload", or "none".'
    );
    expect(() => parseRunner({ workspace: [] })).toThrow("runner.workspace: expected an object.");
    expect(() => parseRunner({ workspace: { exclude: [".git", 42] } })).toThrow(
      "runner.workspace.exclude[1]: expected a string."
    );
  });

  it("ignores inherited runtime fields", async () => {
    await withObjectPrototypeProperties({ type: "docker" }, () => {
      expect(parseRuntime({})).toEqual({ type: "host" });
      expect(() => parseRuntime({ type: "docker" })).toThrow('runtime.type: expected "host".');
    });
  });

  it("deep-merges runtime config while project arrays replace global arrays", () => {
    expect(
      deepMergeDocuments(
        {
          runtime: {
            type: "host",
            runner: {
              workspace: {
                exclude: ["global-cache"]
              }
            }
          }
        },
        {
          runtime: {
            runner: {
              workspace: {
                exclude: ["project-cache"]
              }
            }
          }
        }
      )
    ).toEqual({
      runtime: {
        type: "host",
        runner: {
          workspace: {
            exclude: ["project-cache"]
          }
        }
      }
    });
  });

  it("keeps one-sided runtime arrays when merging", () => {
    expect(
      deepMergeDocuments(
        {
          runtime: {
            runner: {
              workspace: {
                exclude: ["global-cache"]
              }
            }
          }
        },
        {
          runtime: {
            runner: {
              detach: true
            }
          }
        }
      )
    ).toEqual({
      runtime: {
        runner: {
          detach: true,
          workspace: {
            exclude: ["global-cache"]
          }
        }
      }
    });

    expect(
      deepMergeDocuments(
        { runtime: { runner: { detach: false } } },
        {
          runtime: {
            runner: {
              workspace: {
                exclude: ["project-cache"]
              }
            }
          }
        }
      )
    ).toEqual({
      runtime: {
        runner: {
          detach: false,
          workspace: {
            exclude: ["project-cache"]
          }
        }
      }
    });
  });
});
