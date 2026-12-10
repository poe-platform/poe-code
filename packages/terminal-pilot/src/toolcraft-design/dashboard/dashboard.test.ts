import { PassThrough } from "node:stream";
import { TerminalBuffer } from "terminal-pilot";
import { createDashboard } from "toolcraft-design/dashboard/dashboard";
import { computeDashboardLayout, type DashboardLayout } from "toolcraft-design/dashboard/layout";
import type { Rect } from "toolcraft-design/dashboard/types";
import { resetOutputFormatCache, withOutputFormat } from "toolcraft-design/internal/output-format";
import { afterEach, describe, expect, it, vi } from "vitest";

function footerDividerRow(layout: DashboardLayout): string {
  const leftWidth = Math.max(layout.divider.x - layout.footerDivider.left, 0);
  const rightWidth = Math.max(layout.footerDivider.right - layout.divider.x, 0);

  return `├${"─".repeat(leftWidth)}┴${"─".repeat(rightWidth)}┤`;
}

function stripTerminalControl(value: string): string {
  return value.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
}

function renderTerminalOutput(value: string, width: number, height: number): string[] {
  const terminal = new TerminalBuffer(width, height);
  terminal.write(value);

  return Array.from({ length: height }, (_, row) => {
    const line = terminal.displayBuffer.data[row] ?? [];
    return Array.from({ length: width }, (_, column) => line[column]?.[1] ?? " ").join("");
  });
}

function readScreenRect(screen: string[], rect: Rect): string[] {
  return screen
    .slice(rect.y, rect.y + rect.height)
    .map((row) => row.slice(rect.x, rect.x + rect.width));
}

class TestDashboardStdin extends PassThrough {
  rawModes: boolean[] = [];
  resumeCount = 0;

  setRawMode(mode: boolean): void {
    this.rawModes.push(mode);
  }

  override resume(): this {
    this.resumeCount += 1;
    return super.resume();
  }
}

class TestDashboardStdout extends PassThrough {
  columns: number | undefined;
  rows: number | undefined;
  output = "";

  constructor(cols = 80, rows = 24) {
    super();
    this.columns = cols;
    this.rows = rows;
  }

  override write(
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error: Error | null | undefined) => void),
    callback?: (error: Error | null | undefined) => void
  ): boolean {
    this.output += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    return super.write(chunk, encoding as never, callback);
  }
}
describe("createDashboard", () => {
  afterEach(() => {
    resetOutputFormatCache();
  });

  it("returns an object with the expected methods", () => {
    const dashboard = createDashboard();

    expect(dashboard).toMatchObject({
      start: expect.any(Function),
      stop: expect.any(Function),
      appendOutput: expect.any(Function),
      updateStats: expect.any(Function),
      onCommand: expect.any(Function),
      destroy: expect.any(Function)
    });
  });

  it("falls back gracefully outside terminal output mode", () => {
    withOutputFormat("markdown", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout();
      const dashboard = createDashboard({ stdin, stdout });

      dashboard.start();
      dashboard.updateStats({ status: "running", iterations: 3 });
      dashboard.appendOutput({ kind: "info", text: "hello fallback", ts: 1 });
      dashboard.stop();
      dashboard.destroy();

      expect(stdin.rawModes).toEqual([]);
      expect(stdout.output).toContain("hello fallback");
      expect(stdout.output).not.toContain("\u001b[?1049h");
      expect(stdout.output).not.toContain("\u001b[?25l");
    });
  });

  it("calls onCommand handlers for resolved commands", () => {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout();
      const dashboard = createDashboard({ stdin, stdout });
      const commands: string[] = [];

      dashboard.onCommand((command) => {
        commands.push(command);
      });

      dashboard.start();
      stdin.emit("data", Buffer.from("e"));

      expect(commands).toEqual(["edit"]);

      dashboard.destroy();
    });
  });

  it("renders buffered output on start and restores terminal state on stop", () => {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout();
      const dashboard = createDashboard({ stdin, stdout });

      dashboard.appendOutput({ kind: "info", text: "before start", ts: 1 });
      dashboard.start();
      dashboard.stop();

      expect(stdin.rawModes).toEqual([true, false]);
      expect(stdout.output).toContain("\u001b[?1049h");
      expect(stdout.output).toContain("\u001b[?1049l");
      expect(stdout.output).toContain("\u001b[?25l");
      expect(stdout.output).toContain("\u001b[?25h");
      expect(stripTerminalControl(stdout.output)).toContain("before start");
    });
  });

  it("scrolls history, holds it during new output, and follows on F", () => {
    vi.useFakeTimers();
    try {
      withOutputFormat("terminal", () => {
        const stdin = new TestDashboardStdin();
        const stdout = new TestDashboardStdout(80, 8);
        const dashboard = createDashboard({ stdin, stdout });
        for (let index = 0; index < 10; index += 1) {
          dashboard.appendOutput({ kind: "info", text: `entry ${index}`, ts: index });
        }
        dashboard.start();
        const screen = () => renderTerminalOutput(stdout.output, 80, 8).join("\n");
        expect(screen()).toContain("entry 9");
        stdin.emit("data", Buffer.from("\u001b[A"));
        vi.advanceTimersByTime(16);
        expect(screen()).toContain("entry 8");
        expect(screen()).not.toContain("entry 9");
        for (let index = 10; index < 300; index += 1) {
          dashboard.appendOutput({ kind: "info", text: `entry ${index}`, ts: index });
        }
        expect(screen()).toContain("entry 8");
        expect(screen()).not.toContain("entry 299");
        stdin.emit("data", Buffer.from("F"));
        expect(screen()).toContain("entry 299");
        expect(screen()).not.toContain("entry 8");
        dashboard.destroy();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles navigation internally without forwarding it to run commands", () => {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout();
      const dashboard = createDashboard({ stdin, stdout });
      const commands: string[] = [];

      dashboard.onCommand((command) => {
        commands.push(command);
      });

      dashboard.start();
      stdin.emit("data", Buffer.from("\u001b[A"));
      stdin.emit("data", Buffer.from("j"));
      stdin.emit("data", Buffer.from("f"));

      expect(commands).toEqual([]);

      dashboard.destroy();
    });
  });

  it("exposes render metrics and toggles a diagnostics HUD without forwarding its key", () => {
    vi.useFakeTimers();
    const stdin = new TestDashboardStdin();
    const stdout = new TestDashboardStdout();
    const dashboard = createDashboard({ stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream });
    const handler = vi.fn(); dashboard.onCommand(handler); dashboard.start();
    for (let index = 0; index < 100; index++) dashboard.appendOutput({ kind: "info", text: `item ${index}`, ts: 0 });
    vi.advanceTimersByTime(16);
    expect(dashboard.getPerformance()).toMatchObject({ frames: 2, requests: 100, coalesced: 99 });
    stdin.emit("data", Buffer.from("\u0007"));
    expect(handler).not.toHaveBeenCalled();
    expect(renderTerminalOutput(stdout.output, 80, 24).join("\n")).toContain("FPS");
    dashboard.destroy(); vi.useRealTimers();
  });

  it("coalesces navigation bursts and forwards quit before repainting", () => {
    vi.useFakeTimers();
    try {
      withOutputFormat("terminal", () => {
        const stdin = new TestDashboardStdin();
        const stdout = new TestDashboardStdout(80, 8);
        const dashboard = createDashboard({ stdin, stdout });
        for (let index = 0; index < 100; index += 1) {
          dashboard.appendOutput({ kind: "info", text: `entry ${index}`, ts: index });
        }
        dashboard.start();
        const write = vi.spyOn(stdout, "write");
        const commands: string[] = [];
        dashboard.onCommand((command) => commands.push(command));
        stdin.emit("data", Buffer.from("\u001b[A".repeat(10) + "q"));
        expect(commands).toEqual(["quit"]);
        expect(write).not.toHaveBeenCalled();
        vi.advanceTimersByTime(16);
        expect(write).toHaveBeenCalledTimes(1);
        const screen = renderTerminalOutput(stdout.output, 80, 8).join("\n");
        expect(screen).toContain("entry 89");
        expect(screen).not.toContain("entry 99");
        stdin.emit("data", Buffer.from("\u001b[A"));
        dashboard.destroy();
        const restored = stdout.output;
        vi.runAllTimers();
        expect(stdout.output).toBe(restored);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces same-status metric bursts while preserving immediate status transitions", () => {
    vi.useFakeTimers();
    try {
      const stdin = new TestDashboardStdin(); const stdout = new TestDashboardStdout();
      const dashboard = createDashboard({ stdin, stdout }); dashboard.start();
      dashboard.updateStats({ status: "running" });
      const write = vi.spyOn(stdout, "write");
      for (let i = 0; i < 100; i++) dashboard.updateStats({ tokensIn: i });
      expect(write).not.toHaveBeenCalled();
      vi.advanceTimersByTime(16); expect(write).toHaveBeenCalledTimes(1);
      dashboard.updateStats({ status: "done" }); expect(write).toHaveBeenCalledTimes(2);
      dashboard.destroy();
    } finally { vi.useRealTimers(); }
  });

  it("coalesces output bursts and cancels pending repaint on destroy", () => {
    vi.useFakeTimers();
    try {
      withOutputFormat("terminal", () => {
        const stdin = new TestDashboardStdin();
        const stdout = new TestDashboardStdout();
        const dashboard = createDashboard({ stdin, stdout });
        dashboard.start();
        const write = vi.spyOn(stdout, "write");
        for (let index = 0; index < 100; index += 1) {
          dashboard.appendOutput({ kind: "info", text: `burst ${index}`, ts: index });
        }
        expect(write).not.toHaveBeenCalled();
        vi.advanceTimersByTime(16);
        expect(write).toHaveBeenCalledTimes(1);
        expect(renderTerminalOutput(stdout.output, 80, 24).join("\n")).toContain("burst 99");
        dashboard.appendOutput({ kind: "info", text: "pending repaint", ts: 100 });
        dashboard.destroy();
        const restored = stdout.output;
        vi.runAllTimers();
        expect(stdout.output).toBe(restored);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps pipeline output and drafts visible when shrinking and expanding", () => {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout(140, 36);
      const dashboard = createDashboard({ title: "Pipeline", appearance: "conversation", stdin, stdout, onSubmit: vi.fn() });
      dashboard.updateStats({ run: {
        activePlanId: "first", phase: "Implement",
        queue: [{ kind: "plan", id: "first", path: "docs/plans/release.md", status: "running" }]
      } });
      dashboard.appendOutput({ kind: "info", role: "agent", text: "Latest pipeline result", ts: 0 });
      dashboard.start();
      stdin.emit("data", Buffer.from("Review this result"));
      for (const [columns, rows] of [[60, 12], [140, 36]] as const) {
        stdout.output = "";
        stdout.columns = columns;
        stdout.rows = rows;
        stdout.emit("resize");
        const text = renderTerminalOutput("\u001b[?7l" + stdout.output, columns, rows).join("\n");
        expect(text).toContain("Latest pipeline result");
        expect(text).toContain("Review this result");
        expect(text).toContain("Esc Browse");
      }
      dashboard.destroy();
    });
  });

  it("redraws only within the new terminal bounds after shrinking", () => {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout(100, 24);
      const dashboard = createDashboard({ stdin, stdout });
      dashboard.appendOutput({ kind: "info", text: "resize fixture", ts: 0 });
      dashboard.start();
      stdout.output = "";
      stdout.columns = 50;
      stdout.rows = 16;
      stdout.emit("resize");
      const screen = renderTerminalOutput("\u001b[?7l" + stdout.output, 50, 16);
      expect(screen[0]!.endsWith("┐")).toBe(true);
      expect(screen[15]!.startsWith("└")).toBe(true);
      expect(screen[15]!.endsWith("┘")).toBe(true);
      expect(screen[1]!.endsWith("│")).toBe(true);
      dashboard.destroy();
    });
  });

  it("re-renders the right pane when stats change after start", () => {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout();
      const dashboard = createDashboard({ stdin, stdout });

      dashboard.start();
      dashboard.updateStats({
        status: "running",
        iterations: 3,
        tokensIn: 120,
        tokensOut: 45,
        elapsedMs: 2_000,
        currentAction: "Generating patch"
      });

      const screen = renderTerminalOutput(stdout.output, stdout.columns ?? 80, stdout.rows ?? 24);

      expect(screen[1]).toContain("Status");
      expect(screen[1]).toContain("Running");
      expect(screen[2]).toContain("Iteration");
      expect(screen[2]).toContain("3");
      expect(screen[3]).toContain("Elapsed");
      expect(screen[3]).toContain("00:00:02");
      expect(screen[5]).toContain("Tokens In");
      expect(screen[5]).toContain("120");
      expect(screen[6]).toContain("Tokens Out");
      expect(screen[6]).toContain("45");
      expect(screen[9]).toContain("Current:");
      expect(screen[10]).toContain("Generating patch");

      dashboard.stop();
      dashboard.destroy();
    });
  });

  it("re-renders the right pane with a custom iterations label", () => {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout();
      const dashboard = createDashboard({ stdin, stdout });

      dashboard.start();
      dashboard.updateStats({
        status: "running",
        iterations: 3,
        iterationsLabel: "Tasks",
        tokensIn: 120,
        tokensOut: 45,
        elapsedMs: 2_000
      });

      const screen = renderTerminalOutput(stdout.output, stdout.columns ?? 80, stdout.rows ?? 24);

      expect(screen[2]).toContain("Tasks");
      expect(screen[2]).toContain("3");

      dashboard.stop();
      dashboard.destroy();
    });
  });

  it.each([{ cols: 120, rows: 32 }, { cols: 160, rows: 50 }])("keeps the divider row clean and the stats pane aligned after repeated updates at $cols×$rows", (size) => {
    vi.useFakeTimers();
    try {
      withOutputFormat("terminal", () => {
        const actions = [
          "Planning next step",
          "Executing tool call",
          "Reviewing tool results",
          "Updating working memory",
          "Preparing final response"
        ];
        const stdin = new TestDashboardStdin();
        const stdout = new TestDashboardStdout(size.cols, size.rows);
        const dashboard = createDashboard({
          stdin,
          stdout,
          title: "Agent Output",
          statsTitle: "Stats"
        });

        dashboard.start();
        dashboard.updateStats({ status: "running", currentAction: "Connecting to provider" });

        for (let iteration = 1; iteration <= 30; iteration += 1) {
          dashboard.appendOutput({
            kind: "tool",
            text:
              iteration % 2 === 0
                ? "Running npm test -- --runInBand"
                : "Tool execution returned a non-zero exit code",
            ts: iteration
          });
          dashboard.updateStats({
            status: iteration === 30 ? "done" : "running",
            iterations: iteration,
            tokensIn: iteration * 137,
            tokensOut: iteration * 89,
            elapsedMs: iteration * 1_000,
            currentAction:
              iteration === 30 ? "Completed" : actions[(iteration - 1) % actions.length]
          });
          if (iteration % 10 === 0) vi.advanceTimersByTime(16);
        }

        const screen = renderTerminalOutput(
          stdout.output,
          stdout.columns ?? size.cols,
          stdout.rows ?? size.rows
        );
        const layout = computeDashboardLayout({
          totalWidth: stdout.columns ?? size.cols,
          totalHeight: stdout.rows ?? size.rows
        });

        expect(screen[0]).toContain("┌─ Agent Output");
        expect(screen[layout.footerDivider.y]).toBe(footerDividerRow(layout));
        expect(readScreenRect(screen, { ...layout.rightPane, height: 10 })).toEqual([
          "Status               Done",
          "Iteration              30",
          "Elapsed          00:00:30",
          "                         ",
          "Tokens In           4,110",
          "Tokens Out          2,670",
          "Total               6,780",
          "                         ",
          "Current:                 ",
          "  Completed              "
        ]);

        dashboard.destroy();
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

it.each([[120, 24], [50, 16], [100, 8]])("keeps the plan queue and saved task count fixed while scrolling at %sx%s", (cols, rows) => {
  vi.useFakeTimers();
  try {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout(cols, rows);
      const dashboard = createDashboard({ stdin, stdout, rightPaneWidth: 44 });
      dashboard.start();
      dashboard.updateStats({ status: "running", iterationsLabel: "Tasks", iterations: 68, iterationsTotal: 90, context: ["Plan 1/3: first.md", "Next 2/3: second.md", "Next 3/3: third.md"], currentAction: "Task 69/90 · implement" });
      for (let index = 0; index < 100; index++) dashboard.appendOutput({ kind: "tool", text: `entry ${index}`, ts: index });
      vi.advanceTimersByTime(20);
      const before = renderTerminalOutput(stdout.output, cols, rows);
      expect(before.join("\n")).toContain("68/90");
      stdin.emit("data", Buffer.from("\u001b[5~"));
      vi.advanceTimersByTime(20);
      const after = renderTerminalOutput(stdout.output, cols, rows);
      expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
      expect(after.join("\n")).toContain("68/90");
      expect(after.join("\n")).not.toBe(before.join("\n"));
      dashboard.destroy();
    });
  } finally { vi.useRealTimers(); }
});

it.each([[50, 6], [50, 5], [20, 6]])("keeps the footer frame intact with plan context at %sx%s", (cols, rows) => {
  vi.useFakeTimers();
  try {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout(cols, rows);
      const dashboard = createDashboard({ stdin, stdout, rightPaneWidth: 44 });
      dashboard.start();
      dashboard.updateStats({ status: "running", iterations: 68, iterationsTotal: 90, context: ["Plan: docs/plans/resumed.md"], currentAction: "Review implementation" });
      vi.advanceTimersByTime(20);
      const screen = renderTerminalOutput(stdout.output, cols, rows);
      expect(screen[rows - 3]).toBe(`├${"─".repeat(cols - 2)}┤`);
      expect(screen[rows - 1]).toBe(`└${"─".repeat(cols - 2)}┘`);
      expect(screen.join("\n")).toContain("68/90");
      dashboard.destroy();
    });
  } finally { vi.useRealTimers(); }
});

it.each([[120, 24], [50, 16]])("pages through consecutive history with fixed plan context at %sx%s", (cols, rows) => {
  vi.useFakeTimers();
  try {
    withOutputFormat("terminal", () => {
      const stdin = new TestDashboardStdin();
      const stdout = new TestDashboardStdout(cols, rows);
      const dashboard = createDashboard({ stdin, stdout, rightPaneWidth: 44 });
      dashboard.start();
      dashboard.updateStats({ context: ["Plan: first.md", "Next: second.md", "Next: third.md"] });
      for (let index = 0; index < 100; index++) dashboard.appendOutput({ kind: "tool", text: `entry ${index}`, ts: index });
      vi.advanceTimersByTime(20);
      const before = renderTerminalOutput(stdout.output, cols, rows);
      const visibleEntries = before.filter(line => line.includes("entry ")).length;
      stdin.emit("data", Buffer.from("\u001b[5~"));
      vi.advanceTimersByTime(20);
      const after = renderTerminalOutput(stdout.output, cols, rows).join("\n");
      expect(after).toContain(`entry ${99 - visibleEntries}`);
      expect(after).not.toContain(`entry ${100 - visibleEntries}`);
      dashboard.destroy();
    });
  } finally { vi.useRealTimers(); }
});
