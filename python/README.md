# langchain-sprites

[![PyPI - Version](https://img.shields.io/pypi/v/langchain-sprites?label=%20)](https://pypi.org/project/langchain-sprites/#history)
[![PyPI - License](https://img.shields.io/pypi/l/langchain-sprites)](https://opensource.org/licenses/MIT)
[![PyPI - Downloads](https://img.shields.io/pepy/dt/langchain-sprites)](https://pypistats.org/packages/langchain-sprites)

[Fly.io Sprites](https://sprites.dev) sandbox integration for Deep Agents. Sprites are persistent, named Linux VMs. A Sprite starts in 1 to 2 seconds, stops automatically when it is idle (a stopped Sprite has no cost), and supports fast checkpoint and restore of the full machine state.

Looking for the JS/TS version? See [`@flydotio/langchain-sprites`](../js) on npm.

## Quick Install

```bash
pip install langchain-sprites
# or
uv add langchain-sprites
```

Create a Sprites API token with the [Sprites CLI](https://docs.sprites.dev) and set it as `SPRITES_TOKEN`.

```python
import os

from sprites import SpritesClient

from langchain_sprites import SpritesSandbox

client = SpritesClient(os.environ["SPRITES_TOKEN"])
sprite = client.create_sprite("my-agent-sandbox")
backend = SpritesSandbox(sprite=sprite, timeout=300)
result = backend.execute("echo hello")
print(result.output)
```

## Usage with Deep Agents

```python
from deepagents import create_deep_agent

agent = create_deep_agent(
    model="anthropic:claude-sonnet-4-5",
    system_prompt="You are a coding assistant with sandbox access.",
    backend=backend,
)
```

## Command output

`execute()` returns stdout and stderr together in `output`, in the order the
command wrote them. It does not raise for a failing command: the exit status is
in `exit_code`. A command that runs past the timeout (default 300 seconds, or
the `timeout` argument) is stopped and returns the output it wrote so far, with
exit code `124`. Output past `max_output_bytes` (default 1 MiB) is dropped and
the result has `truncated=True`.

```python
backend = SpritesSandbox(sprite=sprite, timeout=600, max_output_bytes=256_000)
```

## Persistent sandboxes

Sprites are named and persistent. Do not delete the Sprite, and you can pick it up again later — with all installed packages, files, and state intact:

```python
# Day 1
sprite = client.create_sprite("my-agent-env")
backend = SpritesSandbox(sprite=sprite)
backend.execute("pip install flask")

# Day 2 — the Sprite resumes in about 1 second
sprite = client.sprite("my-agent-env")
backend = SpritesSandbox(sprite=sprite)
backend.execute("python app.py")
```

## Checkpoint and restore

Make a checkpoint of the full machine state before an agent run. Roll back if necessary:

```python
backend.sprite.create_checkpoint("before agent run")
checkpoints = backend.sprite.list_checkpoints()

# Roll back
backend.sprite.restore_checkpoint(checkpoints[0].id)
```

## Cleanup

```python
sprite.destroy()  # permanently deletes the Sprite
```
