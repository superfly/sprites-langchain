# LangChain Sprites

[Fly.io Sprites](https://sprites.dev) sandbox backend for
[LangChain Deep Agents](https://docs.langchain.com/oss/javascript/deepagents/sandboxes),
published on npm as [`@flydotio/langchain-sprites`](js).

It implements Deep Agents' `SandboxBackendProtocol`, so an agent's shell and
file tools run inside a Sprite: a persistent Linux VM that starts in a second
or two, suspends when idle, and can checkpoint and restore its whole state.

- `execute()` runs the command with `bash -lc` in the working directory
  (`/home/sprite` by default) and returns stdout and stderr together, in the
  order they were written.
- A non-zero exit status is returned, not raised. A command that runs past the
  timeout is stopped and returns its output so far with exit code `124`.
- Output past the size cap (1 MiB by default) is dropped and the result is
  marked `truncated`.
- `uploadFiles()` and `downloadFiles()` go through exec, not the filesystem
  API. Sprites 2 doesn't serve filesystem reads, and its filesystem writes
  create root-owned files that the agent's own commands can't change.

LangChain asked third-party sandbox providers to publish their own packages
instead of adding them to the Deep Agents monorepos
([langchain-ai/deepagents#6003](https://github.com/langchain-ai/deepagents/issues/6003)),
so this one is maintained and released here. The code started as
[langchain-ai/deepagentsjs#807](https://github.com/langchain-ai/deepagentsjs/pull/807).

## Development

```bash
cd js
pnpm install
pnpm test                    # unit tests
pnpm typecheck
SPRITES_TOKEN=... pnpm test:int   # creates real Sprites
```

The integration tests run LangChain's standard sandbox conformance suite
(`@langchain/sandbox-standard-tests`) plus Sprites-specific tests against live
Sprites, and delete them afterwards.
