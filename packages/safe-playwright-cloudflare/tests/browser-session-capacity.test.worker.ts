import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { DurableObject } from "cloudflare:workers";
import { sessions, type BrowserWorker } from "@cloudflare/playwright";
import { checkpointBrowserProfile, createPlaywrightCli } from "@poe-platform/safe-bash/playwright";
import { standardCommands, seqCommands, Shell } from "@poe-platform/safe-bash";
import { createCloudflarePlaywrightAdapter } from "../src/index.js";

interface Env {
  BROWSER: BrowserWorker;
  SESSIONS: DurableObjectNamespace<CapacitySessions>;
}

export class CapacitySessions extends DurableObject<Env> {
  #requests: { method: string; url: string }[] = [];
  #cli = createPlaywrightCli({
    namedSessionAttachment: true,
    adapter: createCloudflarePlaywrightAdapter({
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        this.#requests.push({ method: init?.method ?? "GET", url: String(input) });
        return this.env.BROWSER.fetch(input, init);
      }
    } as BrowserWorker),
    limits: { maxSessions: 2 },
    persistence: {
      async restore() {
        return undefined;
      },
      async checkpoint(session, signal) {
        await checkpointBrowserProfile(session, { maxBytes: 2 * 1024 * 1024, maxTabs: 8 }, signal);
      },
      async delete() {}
    }
  });
  #fs = createMemoryFuseFileSystem();

  async run(command: string) {
    const before = this.#requests.length;
    const shell = new Shell({ fs: this.#fs })
      .use(standardCommands())
      .use(seqCommands())
      .use({ name: this.#cli.plugin.name, setup: this.#cli.plugin.setup });
    const signal = new AbortController();
    let result;
    try {
      result = await shell.exec(command, { signal: signal.signal });
    } finally {
      await shell.dispose();
      signal.abort(new Error("Shell call finished"));
    }
    return {
      command,
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      requests: this.#requests.slice(before),
      sessions: await sessions(this.env.BROWSER)
    };
  }

  async dispose() {
    const errors: string[] = [];
    try {
      await this.#cli.dispose();
    } catch (error) {
      const pending: unknown[] = [error];
      for (let inspected = 0; pending.length && inspected < 16; inspected++) {
        const current = pending.shift();
        errors.push(String(current));
        if (current instanceof AggregateError) pending.push(...current.errors.slice(0, 16));
      }
    }
    return { sessions: await sessions(this.env.BROWSER), errors };
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const origin = await request.text();
    const owner = env.SESSIONS.getByName("capacity-owner");
    const results = [];
    const errors: string[] = [];
    try {
      const commands = new URL(request.url).pathname === "/capacity" ? [
        `PLAYWRIGHT_CLI_SESSION=first playwright-cli open; playwright-cli -s first tab-new ${origin}/set-cookies`,
        "PLAYWRIGHT_CLI_SESSION=ignored playwright-cli -s second open; playwright-cli -s second tab-list",
        "playwright-cli -s third open",
        "export PLAYWRIGHT_CLI_SESSION=authenticated-owner; playwright-cli attach first; playwright-cli tab-list",
        `PLAYWRIGHT_CLI_SESSION=authenticated-owner playwright-cli goto ${origin}/cookies; PLAYWRIGHT_CLI_SESSION=authenticated-owner playwright-cli snapshot`,
        `export PLAYWRIGHT_CLI_SESSION=authenticated-owner; playwright-cli -s second goto ${origin}/cookies; playwright-cli -s second snapshot; playwright-cli detach`,
        "playwright-cli close-all",
        "playwright-cli list",
      ] : [
        `playwright-cli open ${origin}/; playwright-cli tab-new ${origin}/`,
        "playwright-cli snapshot",
        "playwright-cli close",
        `playwright-cli open ${origin}/upload-test`,
        "playwright-cli snapshot",
        "playwright-cli click <upload-ref>",
        "for i in $(seq 1 30); do playwright-cli snapshot > /upload-progress.txt || exit 1; if grep -q 'Uploads finished' /upload-progress.txt; then cat /upload-progress.txt; exit 0; fi; done; cat /upload-progress.txt; exit 1",
        "playwright-cli close-all"
      ];
      for (let command of commands) {
        if (command === "playwright-cli click <upload-ref>") {
          const snapshot = results.at(-1)!.stdout;
          const start = snapshot.indexOf("[ref=");
          const end = snapshot.indexOf("]", start);
          if (start === -1 || end === -1) throw new Error("Upload button snapshot ref missing");
          command = `playwright-cli click ${snapshot.slice(start + 5, end)}`;
        }
        results.push(await owner.run(command));
      }
    } catch (error) {
      errors.push(String(error));
    }
    try {
      const disposal = await owner.dispose();
      errors.push(...disposal.errors);
    } catch (error) {
      errors.push(String(error));
    }
    return Response.json({ results, errors }, { status: errors.length ? 500 : 200 });
  }
};
