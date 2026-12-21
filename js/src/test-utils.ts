/**
 * Test helpers: a stand-in for the SDK's `SpriteCommand`.
 *
 * Not exported from the package.
 */

import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";

export type Step =
  | { stdout: string }
  | { stderr: string }
  | { exit: number }
  | { error: Error };

export class FakeCommand extends EventEmitter {
  readonly stdout = new Readable({ read() {} });
  readonly stderr = new Readable({ read() {} });
  /** Everything written to stdin. */
  readonly stdinData: Buffer[] = [];
  readonly stdin = new Writable({
    write: (chunk: Buffer, _enc, cb) => {
      this.stdinData.push(chunk);
      cb();
    },
  });
  readonly kill = vitestFn();
  readonly close = vitestFn();

  constructor(private readonly steps: Step[]) {
    super();
  }

  /** Replay the steps now, in this tick, after announcing `spawn`. */
  replay(): void {
    this.emit("spawn");
    for (const step of this.steps) {
      if ("stdout" in step) this.stdout.push(Buffer.from(step.stdout));
      else if ("stderr" in step) this.stderr.push(Buffer.from(step.stderr));
      else if ("exit" in step) {
        this.stdout.push(null);
        this.stderr.push(null);
        this.emit("exit", step.exit);
      } else this.emit("error", step.error);
    }
  }
}

/** Minimal call recorder, so this file does not depend on vitest globals. */
function vitestFn(): ((...args: unknown[]) => void) & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  const fn = (...args: unknown[]) => {
    calls.push(args);
  };
  return Object.assign(fn, { calls });
}

/**
 * Build a command that replays `steps` the way the SDK does: data is pushed
 * into the streams, and `exit` pushes EOF and emits `exit` in the same tick.
 * Omit an `exit` step to leave the command running.
 *
 * With `auto` (the default) the steps replay on a later turn of the event
 * loop. Pass `auto: false` and call `replay()` to replay them in the same
 * tick the listeners were attached, before the streams start flowing.
 */
export function fakeCommand(
  steps: Step[],
  { auto = true }: { auto?: boolean } = {},
): FakeCommand {
  const cmd = new FakeCommand(steps);
  if (auto) setImmediate(() => cmd.replay());
  return cmd;
}
