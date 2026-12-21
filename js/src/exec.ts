/**
 * Command execution for SpritesSandbox.
 *
 * The SDK's `execFile()` is not used here, for three reasons:
 *
 * 1. It settles on the command's `exit` event. The SDK emits `exit` right
 *    after pushing the last chunks into the stdout and stderr streams, so
 *    chunks still buffered in those streams can be dropped and the tail of
 *    the output is lost.
 * 2. It buffers stdout and stderr separately and rejects once either passes
 *    `maxBuffer` (10 MB), so a chatty command fails instead of returning.
 * 3. It returns stdout and stderr apart, so their order is lost when they
 *    are joined.
 *
 * `runCommand()` waits for both streams to end, keeps output in the order
 * it was written (stderr is redirected into stdout inside the Sprite), and
 * caps what it keeps rather than failing.
 *
 * @packageDocumentation
 */

import type { Sprite, SpriteCommand } from "@fly/sprites";

/** Exit code reported when a command exceeds its timeout (as GNU `timeout`). */
export const TIMEOUT_EXIT_CODE = 124;

/** Default cap on output kept from one command. */
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

/**
 * Bash program that sends stderr to stdout, then runs the user's command in
 * a login shell. Passing the command as `$1` keeps it byte-for-byte intact,
 * so error messages still say `line 1` and no quoting is needed.
 */
const MERGED_OUTPUT_SCRIPT = 'exec 2>&1; exec bash -lc "$1"';

export interface RunCommandOptions {
  cwd: string;
  /** Timeout in milliseconds. 0 disables it. */
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface RunCommandResult {
  output: string;
  exitCode: number;
  truncated: boolean;
  timedOut: boolean;
}

/**
 * Keeps up to `limit` bytes of output, in arrival order, and records whether
 * anything was dropped.
 */
export class OutputCollector {
  #chunks: Buffer[] = [];
  #size = 0;
  #truncated = false;
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = Math.max(0, limit);
  }

  push(chunk: Buffer | string): void {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    const room = this.#limit - this.#size;
    if (room <= 0) {
      if (buf.length > 0) this.#truncated = true;
      return;
    }
    if (buf.length > room) {
      this.#chunks.push(buf.subarray(0, room));
      this.#size += room;
      this.#truncated = true;
      return;
    }
    this.#chunks.push(buf);
    this.#size += buf.length;
  }

  get truncated(): boolean {
    return this.#truncated;
  }

  /** Decode as UTF-8. A multi-byte character cut by the cap is replaced. */
  toString(): string {
    return Buffer.concat(this.#chunks).toString("utf8");
  }
}

/**
 * Run `command` with `bash -lc` in the Sprite and collect its combined
 * output.
 *
 * Resolves once the command has exited and both output streams have ended.
 * A command that runs past `timeoutMs` is killed, and the result carries the
 * output so far with exit code {@link TIMEOUT_EXIT_CODE}.
 *
 * Rejects only when the command could not be run (for example, the
 * connection to the Sprite failed).
 */
export function runCommand(
  sprite: Sprite,
  command: string,
  options: RunCommandOptions,
): Promise<RunCommandResult> {
  return new Promise((resolve, reject) => {
    const collector = new OutputCollector(options.maxOutputBytes);
    let cmd: SpriteCommand;
    try {
      cmd = sprite.spawn("bash", ["-c", MERGED_OUTPUT_SCRIPT, "bash", command], {
        cwd: options.cwd,
      });
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let exitCode: number | undefined;
    let stdoutEnded = false;
    let stderrEnded = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      fn();
    };

    const maybeResolve = () => {
      if (exitCode === undefined || !stdoutEnded || !stderrEnded) return;
      finish(() =>
        resolve({
          output: collector.toString(),
          exitCode: exitCode as number,
          truncated: collector.truncated,
          timedOut: false,
        }),
      );
    };

    cmd.stdout.on("data", (chunk: Buffer) => collector.push(chunk));
    cmd.stderr.on("data", (chunk: Buffer) => collector.push(chunk));
    cmd.stdout.once("end", () => {
      stdoutEnded = true;
      maybeResolve();
    });
    cmd.stderr.once("end", () => {
      stderrEnded = true;
      maybeResolve();
    });
    cmd.once("exit", (code: number) => {
      exitCode = code;
      maybeResolve();
    });
    cmd.once("error", (error: unknown) => {
      if (timedOut) return;
      finish(() => {
        safeClose(cmd);
        reject(error);
      });
    });

    if (options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        const seconds = Math.round(options.timeoutMs / 100) / 10;
        finish(() => {
          try {
            cmd.kill();
          } catch {
            // The connection may already be gone; close() below still runs.
          }
          safeClose(cmd);
          const partial = collector.toString();
          const sep = partial === "" || partial.endsWith("\n") ? "" : "\n";
          resolve({
            output: `${partial}${sep}Command timed out after ${seconds} seconds`,
            exitCode: TIMEOUT_EXIT_CODE,
            truncated: collector.truncated,
            timedOut: true,
          });
        });
      }, options.timeoutMs);
    }
  });
}

function safeClose(cmd: SpriteCommand): void {
  try {
    cmd.close();
  } catch {
    // Already closed.
  }
}

/**
 * Bash program that writes the file named by `$1` to stdout, or exits with a
 * code that says why it can't: 3 missing, 4 a directory, 5 not readable.
 */
const READ_FILE_SCRIPT = [
  'if [ -d "$1" ]; then exit 4; fi',
  'if [ ! -e "$1" ]; then exit 3; fi',
  'if [ ! -r "$1" ]; then exit 5; fi',
  'exec cat -- "$1"',
].join("\n");

export type ReadFileError =
  | "file_not_found"
  | "is_directory"
  | "permission_denied"
  | "invalid_path";

const READ_FILE_ERRORS: Record<number, ReadFileError> = {
  3: "file_not_found",
  4: "is_directory",
  5: "permission_denied",
};

/**
 * Read a file from the Sprite through exec.
 *
 * Sprites 2 does not serve the filesystem read API (`GET /fs/read` answers
 * `unsupported_on_sprites_2`), while exec works on every Sprite, so reads go
 * through `cat`. Relative paths resolve against `cwd`.
 *
 * Rejects only when the command could not be run.
 */
export function readFileViaExec(
  sprite: Sprite,
  path: string,
  cwd: string,
): Promise<{ content: Uint8Array } | { error: ReadFileError }> {
  return new Promise((resolve, reject) => {
    let cmd: SpriteCommand;
    try {
      cmd = sprite.spawn("bash", ["-c", READ_FILE_SCRIPT, "bash", path], {
        cwd,
      });
    } catch (error) {
      reject(error);
      return;
    }

    const chunks: Buffer[] = [];
    let settled = false;
    let exitCode: number | undefined;
    let stdoutEnded = false;
    let stderrEnded = false;

    const maybeResolve = () => {
      if (settled) return;
      if (exitCode === undefined || !stdoutEnded || !stderrEnded) return;
      settled = true;
      if (exitCode === 0) {
        resolve({ content: new Uint8Array(Buffer.concat(chunks)) });
      } else {
        resolve({ error: READ_FILE_ERRORS[exitCode] ?? "invalid_path" });
      }
    };

    cmd.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    cmd.stderr.resume();
    cmd.stdout.once("end", () => {
      stdoutEnded = true;
      maybeResolve();
    });
    cmd.stderr.once("end", () => {
      stderrEnded = true;
      maybeResolve();
    });
    cmd.once("exit", (code: number) => {
      exitCode = code;
      maybeResolve();
    });
    cmd.once("error", (error: unknown) => {
      if (settled) return;
      settled = true;
      safeClose(cmd);
      reject(error);
    });
  });
}

/**
 * Bash program that writes stdin to the file named by `$1`, creating parent
 * directories, or exits with a code that says why it can't: 4 the path is a
 * directory, 5 not writable.
 */
const WRITE_FILE_SCRIPT = [
  'if [ -d "$1" ]; then exit 4; fi',
  'dir=$(dirname -- "$1")',
  'mkdir -p -- "$dir" 2>/dev/null || exit 5',
  'cat > "$1" 2>/dev/null || exit 5',
].join("\n");

/**
 * Write a file in the Sprite through exec, as the Sprite's own user.
 *
 * The filesystem write API on Sprites 2 creates files and parent directories
 * owned by root, so the agent's own shell commands can't add to them later
 * (for example, `mkdir` inside a directory that a write created). Writing
 * through exec keeps everything owned by the user commands run as.
 *
 * Resolves `null` on success. Rejects only when the command could not be run.
 */
export function writeFileViaExec(
  sprite: Sprite,
  path: string,
  content: Uint8Array,
  cwd: string,
): Promise<ReadFileError | null> {
  return new Promise((resolve, reject) => {
    let cmd: SpriteCommand;
    try {
      cmd = sprite.spawn("bash", ["-c", WRITE_FILE_SCRIPT, "bash", path], {
        cwd,
      });
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let exitCode: number | undefined;
    let stdoutEnded = false;
    let stderrEnded = false;

    const maybeResolve = () => {
      if (settled) return;
      if (exitCode === undefined || !stdoutEnded || !stderrEnded) return;
      settled = true;
      resolve(exitCode === 0 ? null : (READ_FILE_ERRORS[exitCode] ?? "invalid_path"));
    };

    cmd.stdout.resume();
    cmd.stderr.resume();
    cmd.stdout.once("end", () => {
      stdoutEnded = true;
      maybeResolve();
    });
    cmd.stderr.once("end", () => {
      stderrEnded = true;
      maybeResolve();
    });
    cmd.once("exit", (code: number) => {
      exitCode = code;
      maybeResolve();
    });
    cmd.once("error", (error: unknown) => {
      if (settled) return;
      settled = true;
      safeClose(cmd);
      reject(error);
    });
    cmd.once("spawn", () => {
      cmd.stdin.end(Buffer.from(content));
    });
  });
}
