import { describe, it, expect, vi, afterEach } from "vitest";
import type { Sprite } from "@fly/sprites";

import { OutputCollector, runCommand, TIMEOUT_EXIT_CODE } from "./exec.js";
import { fakeCommand, type Step } from "./test-utils.js";

function spriteRunning(steps: Step[], auto = true) {
  const cmd = fakeCommand(steps, { auto });
  const spawn = vi.fn(() => cmd);
  return { sprite: { spawn } as unknown as Sprite, spawn, cmd };
}

const opts = { cwd: "/home/sprite", timeoutMs: 0, maxOutputBytes: 1024 };

afterEach(() => {
  vi.useRealTimers();
});

describe("runCommand", () => {
  it("runs the command in a login shell with stderr merged into stdout", async () => {
    const { sprite, spawn } = spriteRunning([{ stdout: "hi\n" }, { exit: 0 }]);

    await runCommand(sprite, "echo 'hi' | cat", opts);

    expect(spawn).toHaveBeenCalledWith(
      "bash",
      ["-c", 'exec 2>&1; exec bash -lc "$1"', "bash", "echo 'hi' | cat"],
      { cwd: "/home/sprite" },
    );
  });

  it("keeps output still buffered in the streams when exit arrives", async () => {
    // Output and exit land before the streams start flowing. A reader that
    // settles on `exit` (as the SDK's execFile() does) sees no output here.
    const { sprite, cmd } = spriteRunning(
      [{ stdout: "first\n" }, { stdout: "last\n" }, { exit: 0 }],
      false,
    );

    const pending = runCommand(sprite, "cmd", opts);
    cmd.replay();
    const result = await pending;

    expect(result).toEqual({
      output: "first\nlast\n",
      exitCode: 0,
      truncated: false,
      timedOut: false,
    });
  });

  it("returns non-zero exit codes with their output", async () => {
    const { sprite } = spriteRunning([{ stderr: "boom\n" }, { exit: 2 }]);

    const result = await runCommand(sprite, "exit 2", opts);

    expect(result.exitCode).toBe(2);
    expect(result.output).toBe("boom\n");
  });

  it("caps output and reports truncation instead of failing", async () => {
    const { sprite } = spriteRunning([
      { stdout: "a".repeat(600) },
      { stdout: "b".repeat(600) },
      { stdout: "c".repeat(600) },
      { exit: 0 },
    ]);

    const result = await runCommand(sprite, "yes", opts);

    expect(result.exitCode).toBe(0);
    expect(result.truncated).toBe(true);
    expect(result.output).toBe("a".repeat(600) + "b".repeat(424));
  });

  it("kills a command that runs past its timeout and returns partial output", async () => {
    const { sprite, cmd } = spriteRunning([{ stdout: "working" }]);

    const result = await runCommand(sprite, "sleep 1000", {
      ...opts,
      timeoutMs: 50,
    });

    expect(result.exitCode).toBe(TIMEOUT_EXIT_CODE);
    expect(result.timedOut).toBe(true);
    expect(result.output).toBe(
      "working\nCommand timed out after 0.1 seconds",
    );
    expect(cmd.kill.calls.length).toBe(1);
    expect(cmd.close.calls.length).toBe(1);
  });

  it("rejects when the command cannot be run", async () => {
    const { sprite, cmd } = spriteRunning([
      { error: new Error("connection refused") },
    ]);

    await expect(runCommand(sprite, "true", opts)).rejects.toThrow(
      "connection refused",
    );
    expect(cmd.close.calls.length).toBe(1);
  });
});

describe("OutputCollector", () => {
  it("does not mark empty chunks past the limit as truncated", () => {
    const c = new OutputCollector(2);
    c.push("ab");
    c.push("");
    expect(c.truncated).toBe(false);
    expect(c.toString()).toBe("ab");
  });

  it("keeps everything when the limit is not reached", () => {
    const c = new OutputCollector(10);
    c.push("ab");
    c.push(Buffer.from("cd"));
    expect(c.truncated).toBe(false);
    expect(c.toString()).toBe("abcd");
  });
});
