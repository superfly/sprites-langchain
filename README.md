# LangChain Sprites

[Fly.io Sprites](https://sprites.dev) sandbox backends for
[LangChain Deep Agents](https://docs.langchain.com/oss/python/deepagents/sandboxes).
Each package implements Deep Agents' `SandboxBackendProtocol`, so an agent's
shell and file tools run inside a Sprite: a persistent Linux VM that starts in
a second or two, suspends when idle, and can checkpoint and restore its whole
state.

| Package | Registry | Source |
| ------- | -------- | ------ |
| `langchain-sprites` | PyPI | [`python/`](python) |
| `@flydotio/langchain-sprites` | npm | [`js/`](js) |

Both packages behave the same way:

- `execute()` runs the command with `bash -lc` in the working directory
  (`/home/sprite` by default) and returns stdout and stderr together, in the
  order they were written.
- A non-zero exit status is returned, not raised. A command that runs past the
  timeout is stopped and returns its output so far with exit code `124`.
- Output past the size cap (1 MiB by default) is dropped and the result is
  marked `truncated`.

LangChain asked third-party sandbox providers to publish their own packages
instead of adding them to the Deep Agents monorepos
([langchain-ai/deepagents#6003](https://github.com/langchain-ai/deepagents/issues/6003)),
so these are maintained and released here. The code started as
[langchain-ai/deepagents#6001](https://github.com/langchain-ai/deepagents/pull/6001)
(Python) and
[langchain-ai/deepagentsjs#807](https://github.com/langchain-ai/deepagentsjs/pull/807)
(JS).

## Development

```bash
# Python
cd python
make test      # unit tests, no network
make lint      # ruff + ty
SPRITES_TOKEN=... make integration_tests   # creates real Sprites

# JS
cd js
pnpm install
pnpm test      # unit tests
pnpm typecheck
SPRITES_TOKEN=... pnpm test:int            # creates real Sprites
```

Integration tests run LangChain's standard sandbox conformance suites
(`langchain-tests` for Python, `@langchain/sandbox-standard-tests` for JS)
against a live Sprite and delete it afterwards.
