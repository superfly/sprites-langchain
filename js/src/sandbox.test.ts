import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  SpritesSandbox,
  SpritesSandboxError,
  createSpritesSandboxFactory,
  createSpritesSandboxFactoryFromSandbox,
} from "./index.js";
import { fakeCommand, type FakeCommand } from "./test-utils.js";

const { mockSprite, mockClient } = vi.hoisted(() => {
  const mockSprite = {
    name: "mock-sprite",
    spawn: vi.fn(),
    delete: vi.fn(),
    createCheckpoint: vi.fn(),
    restoreCheckpoint: vi.fn(),
    listCheckpoints: vi.fn(),
  };

  const mockClient = {
    createSprite: vi.fn(),
    getSprite: vi.fn(),
    listAllSprites: vi.fn(),
  };

  return { mockSprite, mockClient };
});

vi.mock("@fly/sprites", () => {
  class MockExecError extends Error {
    constructor(
      message: string,
      public readonly result: {
        stdout: string;
        stderr: string;
        exitCode: number;
      },
    ) {
      super(message);
      this.name = "ExecError";
    }

    get exitCode() {
      return this.result.exitCode;
    }

    get stdout() {
      return this.result.stdout;
    }

    get stderr() {
      return this.result.stderr;
    }
  }

  class MockFilesystemError extends Error {
    constructor(
      message: string,
      public readonly code: string,
      public readonly path: string,
    ) {
      super(message);
      this.name = "FilesystemError";
    }
  }

  return {
    SpritesClient: class MockSpritesClient {
      createSprite = mockClient.createSprite;
      getSprite = mockClient.getSprite;
      listAllSprites = mockClient.listAllSprites;
    },
    Sprite: class MockSprite {},
    ExecError: MockExecError,
    FilesystemError: MockFilesystemError,
  };
});

/** Build a mock checkpoint/restore stream that emits the given messages. */
function mockStream(
  messages: Array<{ type: string; data?: string; error?: string }>,
) {
  return {
    processAll: vi.fn(
      async (handler: (msg: (typeof messages)[number]) => void) => {
        for (const msg of messages) {
          handler(msg);
        }
      },
    ),
  };
}

describe("SpritesSandbox", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.SPRITES_TOKEN = "test-token";
    vi.clearAllMocks();
    mockClient.createSprite.mockResolvedValue(mockSprite);
    mockClient.getSprite.mockResolvedValue(mockSprite);
    mockSprite.spawn.mockImplementation(() => fakeCommand([{ exit: 0 }]));
    mockSprite.delete.mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("constructor", () => {
    it("should create instance with default options", () => {
      const sandbox = new SpritesSandbox();
      expect(sandbox).toBeInstanceOf(SpritesSandbox);
      expect(sandbox.id).toMatch(/^deepagents-[0-9a-f]{8}$/);
    });

    it("should use the provided name as id", () => {
      const sandbox = new SpritesSandbox({ name: "my-sandbox" });
      expect(sandbox.id).toBe("my-sandbox");
    });

    it("should not be running before initialization", () => {
      const sandbox = new SpritesSandbox();
      expect(sandbox.isRunning).toBe(false);
    });

    it("should default the working directory", () => {
      const sandbox = new SpritesSandbox();
      expect(sandbox.workdir).toBe("/home/sprite");
    });

    it("should accept a custom working directory", () => {
      const sandbox = new SpritesSandbox({ workdir: "/app" });
      expect(sandbox.workdir).toBe("/app");
    });
  });

  describe("instance property", () => {
    it("should throw when accessed before initialization", () => {
      const sandbox = new SpritesSandbox();
      expect(() => sandbox.instance).toThrow(SpritesSandboxError);
      expect(() => sandbox.instance).toThrow("Sandbox not initialized");
    });
  });

  describe("initialize", () => {
    it("should initialize the sandbox", async () => {
      const sandbox = new SpritesSandbox({ name: "my-sandbox" });
      await sandbox.initialize();

      expect(sandbox.isRunning).toBe(true);
      expect(mockClient.createSprite).toHaveBeenCalledWith("my-sandbox", {});
    });

    it("should pass creation options through to the SDK", async () => {
      const sandbox = new SpritesSandbox({
        name: "my-sandbox",
        config: { ramMB: 2048, cpus: 2 },
        environment: { FOO: "bar" },
        labels: ["ci"],
        runtime: "dev",
        waitForCapacity: true,
      });
      await sandbox.initialize();

      expect(mockClient.createSprite).toHaveBeenCalledWith("my-sandbox", {
        config: { ramMB: 2048, cpus: 2 },
        environment: { FOO: "bar" },
        labels: ["ci"],
        runtime: "dev",
        waitForCapacity: true,
      });
    });

    it("should throw when initialized twice", async () => {
      const sandbox = new SpritesSandbox();
      await sandbox.initialize();

      await expect(sandbox.initialize()).rejects.toThrow(
        "Sandbox is already initialized",
      );
    });

    it("should throw on authentication failure", async () => {
      delete process.env.SPRITES_TOKEN;
      const sandbox = new SpritesSandbox();

      await expect(sandbox.initialize()).rejects.toThrow(
        "Failed to authenticate with Sprites",
      );
    });

    it("should throw SANDBOX_CREATION_FAILED when creation fails", async () => {
      mockClient.createSprite.mockRejectedValue(new Error("quota exceeded"));
      const sandbox = new SpritesSandbox();

      await expect(sandbox.initialize()).rejects.toMatchObject({
        code: "SANDBOX_CREATION_FAILED",
      });
    });

    it("should upload initial files", async () => {
      const sandbox = new SpritesSandbox({
        initialFiles: { "main.js": "console.log('hi')" },
      });
      await sandbox.initialize();

      const [file, args, opts] = mockSprite.spawn.mock.calls[0];
      expect([file, args[0], args[2], args[3], opts]).toEqual([
        "bash",
        "-c",
        "bash",
        "main.js",
        { cwd: "/home/sprite" },
      ]);
      const cmd = mockSprite.spawn.mock.results[0].value as FakeCommand;
      expect(Buffer.concat(cmd.stdinData).toString()).toBe(
        "console.log('hi')",
      );
    });

    it("should throw when initial file upload fails", async () => {
      mockSprite.spawn.mockImplementation(() => fakeCommand([{ exit: 5 }]));
      const sandbox = new SpritesSandbox({
        initialFiles: { "main.js": "console.log('hi')" },
      });

      await expect(sandbox.initialize()).rejects.toMatchObject({
        code: "FILE_OPERATION_FAILED",
      });
    });
  });

  describe("static create", () => {
    it("should create and initialize in one step", async () => {
      const sandbox = await SpritesSandbox.create({ name: "one-step" });
      expect(sandbox.isRunning).toBe(true);
    });
  });

  describe("execute", () => {
    const MERGED = 'exec 2>&1; exec bash -lc "$1"';

    it("should run commands via bash -lc in the workdir", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ stdout: "hello\n" }, { exit: 0 }]),
      );

      const sandbox = await SpritesSandbox.create();
      const result = await sandbox.execute("echo hello");

      expect(mockSprite.spawn).toHaveBeenCalledWith(
        "bash",
        ["-c", MERGED, "bash", "echo hello"],
        { cwd: "/home/sprite" },
      );
      expect(result).toEqual({
        output: "hello\n",
        exitCode: 0,
        truncated: false,
      });
    });

    it("should combine stdout and stderr", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ stdout: "out" }, { stderr: "err" }, { exit: 0 }]),
      );

      const sandbox = await SpritesSandbox.create();
      const result = await sandbox.execute("some command");

      expect(result.output).toBe("outerr");
    });

    it("should return non-zero exit codes instead of throwing", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ stdout: "boom\n" }, { exit: 2 }]),
      );

      const sandbox = await SpritesSandbox.create();
      const result = await sandbox.execute("exit 2");

      expect(result.exitCode).toBe(2);
      expect(result.output).toBe("boom\n");
    });

    it("should return exit code 124 with partial output on timeout", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ stdout: "started\n" }]),
      );

      const sandbox = await SpritesSandbox.create({ timeout: 0.05 });
      const result = await sandbox.execute("sleep 1000");

      expect(result.exitCode).toBe(124);
      expect(result.output).toBe(
        "started\nCommand timed out after 0.1 seconds",
      );
    });

    it("should truncate output past maxOutputBytes", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ stdout: "0123456789" }, { exit: 0 }]),
      );

      const sandbox = await SpritesSandbox.create({ maxOutputBytes: 4 });
      const result = await sandbox.execute("seq 10");

      expect(result).toEqual({
        output: "0123",
        exitCode: 0,
        truncated: true,
      });
    });

    it("should throw COMMAND_FAILED when the command cannot run", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ error: new Error("connection lost") }]),
      );

      const sandbox = await SpritesSandbox.create();

      await expect(sandbox.execute("true")).rejects.toMatchObject({
        code: "COMMAND_FAILED",
      });
    });

    it("should throw when not initialized", async () => {
      const sandbox = new SpritesSandbox();
      await expect(sandbox.execute("true")).rejects.toThrow(
        "Sandbox not initialized",
      );
    });
  });

  describe("uploadFiles", () => {
    it("should write each file through exec, piping content to stdin", async () => {
      const sandbox = await SpritesSandbox.create();
      const encoder = new TextEncoder();

      const results = await sandbox.uploadFiles([
        ["a.txt", encoder.encode("aaa")],
        ["dir/b.txt", encoder.encode("bbb")],
      ]);

      expect(results).toEqual([
        { path: "a.txt", error: null },
        { path: "dir/b.txt", error: null },
      ]);
      const calls = mockSprite.spawn.mock.calls;
      expect(calls.map(([, args]) => args[3])).toEqual(["a.txt", "dir/b.txt"]);
      expect(calls.every(([, , opts]) => opts.cwd === "/home/sprite")).toBe(
        true,
      );
      const written = mockSprite.spawn.mock.results.map((r) =>
        Buffer.concat((r.value as FakeCommand).stdinData).toString(),
      );
      expect(written).toEqual(["aaa", "bbb"]);
    });

    it("should map script exit codes to errors", async () => {
      mockSprite.spawn
        .mockImplementationOnce(() => fakeCommand([{ exit: 0 }]))
        .mockImplementationOnce(() => fakeCommand([{ exit: 5 }]))
        .mockImplementationOnce(() => fakeCommand([{ exit: 4 }]));

      const sandbox = await SpritesSandbox.create();
      const bytes = new TextEncoder().encode("x");

      const results = await sandbox.uploadFiles([
        ["a.txt", bytes],
        ["/etc/b.txt", bytes],
        ["dir", bytes],
      ]);

      expect(results.map((r) => r.error)).toEqual([
        null,
        "permission_denied",
        "is_directory",
      ]);
    });

    it("should report a failed connection as an error for that file", async () => {
      mockSprite.spawn.mockImplementationOnce(() =>
        fakeCommand([{ error: new Error("connection lost") }]),
      );

      const sandbox = await SpritesSandbox.create();
      const results = await sandbox.uploadFiles([
        ["a.txt", new TextEncoder().encode("x")],
        ["b.txt", new TextEncoder().encode("y")],
      ]);

      expect(results[0].error).toBe("invalid_path");
      expect(results[1].error).toBeNull();
    });
  });

  describe("downloadFiles", () => {
    it("should read file contents through exec", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ stdout: "hel" }, { stdout: "lo" }, { exit: 0 }]),
      );

      const sandbox = await SpritesSandbox.create();
      const results = await sandbox.downloadFiles(["a.txt"]);

      expect(mockSprite.spawn.mock.calls[0][1][3]).toBe("a.txt");
      expect(results[0].error).toBeNull();
      expect(new TextDecoder().decode(results[0].content!)).toBe("hello");
    });

    it("should keep binary content intact", async () => {
      const bytes = Buffer.from([0, 255, 128, 10, 13]);
      mockSprite.spawn.mockImplementation(() => {
        const cmd = fakeCommand([{ exit: 0 }], { auto: false });
        setImmediate(() => {
          cmd.stdout.push(bytes);
          cmd.replay();
        });
        return cmd;
      });

      const sandbox = await SpritesSandbox.create();
      const [result] = await sandbox.downloadFiles(["blob.bin"]);

      expect(Buffer.from(result.content!)).toEqual(bytes);
    });

    it("should map script exit codes to errors", async () => {
      mockSprite.spawn
        .mockImplementationOnce(() =>
          fakeCommand([{ stdout: "hello" }, { exit: 0 }]),
        )
        .mockImplementationOnce(() => fakeCommand([{ exit: 3 }]))
        .mockImplementationOnce(() => fakeCommand([{ exit: 4 }]))
        .mockImplementationOnce(() => fakeCommand([{ exit: 5 }]))
        .mockImplementationOnce(() => fakeCommand([{ exit: 1 }]));

      const sandbox = await SpritesSandbox.create();
      const results = await sandbox.downloadFiles([
        "a.txt",
        "missing.txt",
        "dir",
        "/etc/shadow",
        "weird",
      ]);

      expect(results[0].error).toBeNull();
      expect(results.slice(1)).toEqual([
        { path: "missing.txt", content: null, error: "file_not_found" },
        { path: "dir", content: null, error: "is_directory" },
        { path: "/etc/shadow", content: null, error: "permission_denied" },
        { path: "weird", content: null, error: "invalid_path" },
      ]);
    });
  });

  describe("close", () => {
    it("should delete the sprite", async () => {
      const sandbox = await SpritesSandbox.create();
      await sandbox.close();

      expect(mockSprite.delete).toHaveBeenCalled();
      expect(sandbox.isRunning).toBe(false);
    });

    it("should be a no-op when not initialized", async () => {
      const sandbox = new SpritesSandbox();
      await sandbox.close();

      expect(mockSprite.delete).not.toHaveBeenCalled();
    });

    it("kill should alias close", async () => {
      const sandbox = await SpritesSandbox.create();
      await sandbox.kill();

      expect(mockSprite.delete).toHaveBeenCalled();
      expect(sandbox.isRunning).toBe(false);
    });
  });

  describe("checkpoint", () => {
    it("should create a checkpoint and return the newest one", async () => {
      const older = {
        id: "v1",
        createTime: new Date("2026-01-01T00:00:00Z"),
      };
      const newest = {
        id: "v2",
        createTime: new Date("2026-02-01T00:00:00Z"),
        comment: "test",
      };
      mockSprite.createCheckpoint.mockResolvedValue(
        mockStream([{ type: "info", data: "starting" }, { type: "complete" }]),
      );
      mockSprite.listCheckpoints.mockResolvedValue([
        { id: "Current", createTime: new Date("2026-03-01T00:00:00Z") },
        older,
        newest,
      ]);

      const sandbox = await SpritesSandbox.create();
      const checkpoint = await sandbox.checkpoint("test");

      expect(mockSprite.createCheckpoint).toHaveBeenCalledWith("test");
      expect(checkpoint).toBe(newest);
    });

    it("should throw CHECKPOINT_FAILED on stream errors", async () => {
      mockSprite.createCheckpoint.mockResolvedValue(
        mockStream([{ type: "error", error: "disk full" }]),
      );

      const sandbox = await SpritesSandbox.create();

      await expect(sandbox.checkpoint()).rejects.toMatchObject({
        code: "CHECKPOINT_FAILED",
      });
    });
  });

  describe("restore", () => {
    it("should restore a checkpoint", async () => {
      mockSprite.restoreCheckpoint.mockResolvedValue(
        mockStream([{ type: "complete" }]),
      );

      const sandbox = await SpritesSandbox.create();
      await sandbox.restore("v1");

      expect(mockSprite.restoreCheckpoint).toHaveBeenCalledWith("v1");
    });

    it("should throw CHECKPOINT_FAILED on stream errors", async () => {
      mockSprite.restoreCheckpoint.mockResolvedValue(
        mockStream([{ type: "error", error: "no such checkpoint" }]),
      );

      const sandbox = await SpritesSandbox.create();

      await expect(sandbox.restore("v99")).rejects.toMatchObject({
        code: "CHECKPOINT_FAILED",
      });
    });
  });

  describe("fromName", () => {
    it("should connect to an existing sprite", async () => {
      const sandbox = await SpritesSandbox.fromName("mock-sprite");

      expect(mockClient.getSprite).toHaveBeenCalledWith("mock-sprite");
      expect(sandbox.isRunning).toBe(true);
      expect(sandbox.id).toBe("mock-sprite");
      expect(mockClient.createSprite).not.toHaveBeenCalled();
    });

    it("should throw SANDBOX_NOT_FOUND for missing sprites", async () => {
      mockClient.getSprite.mockRejectedValue(new Error("404"));

      await expect(SpritesSandbox.fromName("nope")).rejects.toMatchObject({
        code: "SANDBOX_NOT_FOUND",
      });
    });
  });

  describe("deleteAll", () => {
    it("should delete all sprites with the given prefix", async () => {
      const spriteA = { delete: vi.fn().mockResolvedValue(undefined) };
      const spriteB = { delete: vi.fn().mockRejectedValue(new Error("gone")) };
      mockClient.listAllSprites.mockResolvedValue([spriteA, spriteB]);

      const deleted = await SpritesSandbox.deleteAll("ci-");

      expect(mockClient.listAllSprites).toHaveBeenCalledWith("ci-");
      expect(deleted).toBe(1);
    });

    it("should reject an empty prefix", async () => {
      await expect(SpritesSandbox.deleteAll("")).rejects.toThrow(
        "non-empty name prefix",
      );
    });
  });

  describe("getWorkDir / getUserHomeDir", () => {
    it("should return the configured workdir", async () => {
      const sandbox = await SpritesSandbox.create({ workdir: "/app" });
      expect(await sandbox.getWorkDir()).toBe("/app");
    });

    it("should resolve the home directory via the shell", async () => {
      mockSprite.spawn.mockImplementation(() =>
        fakeCommand([{ stdout: "/home/sprite" }, { exit: 0 }]),
      );

      const sandbox = await SpritesSandbox.create();
      expect(await sandbox.getUserHomeDir()).toBe("/home/sprite");
    });
  });

  describe("factories", () => {
    it("createSpritesSandboxFactory should create a new sandbox per call", async () => {
      const factory = createSpritesSandboxFactory();

      const sandbox1 = await factory();
      const sandbox2 = await factory();

      expect(sandbox1).not.toBe(sandbox2);
      expect(mockClient.createSprite).toHaveBeenCalledTimes(2);
    });

    it("createSpritesSandboxFactoryFromSandbox should reuse the sandbox", async () => {
      const sandbox = await SpritesSandbox.create();
      const factory = createSpritesSandboxFactoryFromSandbox(sandbox);

      const runtime = {} as never;
      expect(factory(runtime)).toBe(sandbox);
      expect(factory(runtime)).toBe(sandbox);
    });
  });
});
