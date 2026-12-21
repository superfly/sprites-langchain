from __future__ import annotations

from unittest.mock import MagicMock

from sprites.exceptions import (
    ExecError,
    FileNotFoundError_,
    FilesystemError,
    IsADirectoryError_,
    PermissionError_,
)
from sprites.exceptions import (
    TimeoutError as SpritesTimeoutError,
)

import langchain_sprites
from langchain_sprites.sandbox import SpritesSandbox

COMMAND_TIMEOUT_EXIT_CODE = 124
EXPECTED_EXIT_CODE = 2
EXPECTED_TIMEOUT = 5
EXPECTED_WRITE_COUNT = 2
MERGED = 'exec 2>&1; exec bash -lc "$1"'


def _make_sandbox(**kwargs: object) -> tuple[SpritesSandbox, MagicMock]:
    mock_sprite = MagicMock()
    mock_sprite.name = "my-sprite"
    sb = SpritesSandbox(sprite=mock_sprite, **kwargs)  # ty: ignore[invalid-argument-type]
    return sb, mock_sprite


def _command(
    mock_sprite: MagicMock,
    writes: list[tuple[str, bytes]] = (),  # ty: ignore[invalid-parameter-default]
    *,
    error: BaseException | None = None,
) -> MagicMock:
    """Make `sprite.command(...)` return a command that writes to its sinks.

    Each write is `("stdout" | "stderr", data)`, written in order when
    `run()` is called. `run()` then raises `error`, if given.
    """
    cmd = MagicMock()

    def command(*_args: str, **kwargs: object) -> MagicMock:
        def run() -> None:
            for stream, data in writes:
                kwargs[stream].write(data)  # ty: ignore[unresolved-attribute]
            if error is not None:
                raise error

        cmd.run.side_effect = run
        return cmd

    mock_sprite.command.side_effect = command
    return cmd


def test_import_sprites() -> None:
    assert langchain_sprites is not None


def test_id_is_sprite_name() -> None:
    sb, _ = _make_sandbox()
    assert sb.id == "my-sprite"


def test_sprite_property_exposes_sdk_object() -> None:
    sb, mock_sprite = _make_sandbox()
    assert sb.sprite is mock_sprite


def test_execute_runs_bash_lc_in_workdir() -> None:
    sb, mock_sprite = _make_sandbox()
    _command(mock_sprite, [("stdout", b"hello\n")])

    result = sb.execute("echo hello")

    args, kwargs = mock_sprite.command.call_args
    assert args == ("bash", "-c", MERGED, "bash", "echo hello")
    assert kwargs["cwd"] == "/home/sprite"
    assert kwargs["timeout"] == 300  # noqa: PLR2004
    assert kwargs["stdout"] is kwargs["stderr"]
    assert result.output == "hello\n"
    assert result.exit_code == 0
    assert result.truncated is False


def test_execute_uses_custom_workdir_and_timeout() -> None:
    sb, mock_sprite = _make_sandbox(timeout=10, workdir="/app")
    _command(mock_sprite)

    sb.execute("true")

    kwargs = mock_sprite.command.call_args.kwargs
    assert kwargs["cwd"] == "/app"
    assert kwargs["timeout"] == 10  # noqa: PLR2004


def test_execute_explicit_timeout_overrides_default() -> None:
    sb, mock_sprite = _make_sandbox(timeout=10)
    _command(mock_sprite)

    sb.execute("true", timeout=EXPECTED_TIMEOUT)

    assert mock_sprite.command.call_args.kwargs["timeout"] == EXPECTED_TIMEOUT


def test_execute_keeps_stdout_and_stderr_in_order() -> None:
    sb, mock_sprite = _make_sandbox()
    _command(
        mock_sprite,
        [("stdout", b"a\n"), ("stderr", b"warning\n"), ("stdout", b"b\n")],
    )

    result = sb.execute("cmd")

    assert result.output == "a\nwarning\nb\n"


def test_execute_returns_nonzero_exit_code() -> None:
    sb, mock_sprite = _make_sandbox()
    _command(
        mock_sprite,
        [("stdout", b"boom\n")],
        error=ExecError("exit status 2", EXPECTED_EXIT_CODE, b"boom\n", b""),
    )

    result = sb.execute("exit 2")

    assert result.exit_code == EXPECTED_EXIT_CODE
    assert result.output == "boom\n"


def test_execute_falls_back_to_sdk_buffer_when_sinks_unused() -> None:
    # Control-mode connections buffer output instead of writing to sinks.
    sb, mock_sprite = _make_sandbox()
    _command(
        mock_sprite,
        error=ExecError("exit status 2", EXPECTED_EXIT_CODE, b"buffered\n", b""),
    )

    result = sb.execute("exit 2")

    assert result.output == "buffered\n"


def test_execute_timeout_keeps_partial_output() -> None:
    sb, mock_sprite = _make_sandbox(timeout=10)
    _command(
        mock_sprite,
        [("stdout", b"started\n")],
        error=SpritesTimeoutError("command timed out after 10s"),
    )

    result = sb.execute("sleep 1000")

    assert result.exit_code == COMMAND_TIMEOUT_EXIT_CODE
    assert result.output == "started\nCommand timed out after 10 seconds"


def test_execute_truncates_past_max_output_bytes() -> None:
    sb, mock_sprite = _make_sandbox(max_output_bytes=4)
    _command(mock_sprite, [("stdout", b"01"), ("stdout", b"2345"), ("stdout", b"6")])

    result = sb.execute("seq 10")

    assert result.output == "0123"
    assert result.truncated is True
    assert result.exit_code == 0


def test_upload_files_writes_via_filesystem() -> None:
    sb, mock_sprite = _make_sandbox()
    mock_path = MagicMock()
    mock_sprite.filesystem.return_value.__truediv__.return_value = mock_path

    responses = sb.upload_files([("/data/a.txt", b"aaa"), ("/data/dir/b.txt", b"bbb")])

    mock_sprite.filesystem.assert_called_with("/home/sprite")
    assert mock_path.write_bytes.call_count == EXPECTED_WRITE_COUNT
    assert [(r.path, r.error) for r in responses] == [
        ("/data/a.txt", None),
        ("/data/dir/b.txt", None),
    ]


def test_upload_files_partial_failure() -> None:
    sb, mock_sprite = _make_sandbox()
    ok_path = MagicMock()
    denied_path = MagicMock()
    denied_path.write_bytes.side_effect = PermissionError_("write", "b.txt")
    mock_sprite.filesystem.return_value.__truediv__.side_effect = [
        ok_path,
        denied_path,
    ]

    responses = sb.upload_files([("/data/a.txt", b"aaa"), ("/data/b.txt", b"bbb")])

    assert responses[0].error is None
    assert responses[1].error == "permission_denied"


def test_download_files_reads_via_filesystem() -> None:
    sb, mock_sprite = _make_sandbox()
    mock_path = MagicMock()
    mock_path.read_bytes.return_value = b"hello"
    mock_sprite.filesystem.return_value.__truediv__.return_value = mock_path

    responses = sb.download_files(["/data/a.txt"])

    assert responses[0].content == b"hello"
    assert responses[0].error is None


def test_download_files_maps_missing_file() -> None:
    sb, mock_sprite = _make_sandbox()
    ok_path = MagicMock()
    ok_path.read_bytes.return_value = b"hello"
    missing_path = MagicMock()
    missing_path.read_bytes.side_effect = FileNotFoundError_("read", "missing.txt")
    mock_sprite.filesystem.return_value.__truediv__.side_effect = [
        ok_path,
        missing_path,
    ]

    responses = sb.download_files(["/data/a.txt", "/data/missing.txt"])

    assert responses[0].error is None
    assert responses[1].content is None
    assert responses[1].error == "file_not_found"


def test_download_files_maps_directory_error() -> None:
    sb, mock_sprite = _make_sandbox()
    dir_path = MagicMock()
    dir_path.read_bytes.side_effect = IsADirectoryError_("read", "dir")
    mock_sprite.filesystem.return_value.__truediv__.return_value = dir_path

    responses = sb.download_files(["/data/dir"])

    assert responses[0].error == "is_directory"


def test_download_files_maps_unstructured_error_by_message() -> None:
    # The server does not always return a structured error code; a missing
    # file can surface as a generic FilesystemError with the raw OS error.
    sb, mock_sprite = _make_sandbox()
    odd_path = MagicMock()
    odd_path.read_bytes.side_effect = FilesystemError(
        "open /home/sprite/missing.txt: no such file or directory",
        "read",
        "missing.txt",
    )
    mock_sprite.filesystem.return_value.__truediv__.return_value = odd_path

    responses = sb.download_files(["/data/missing.txt"])

    assert responses[0].error == "file_not_found"


def test_upload_relative_path_returns_invalid_path() -> None:
    sb, mock_sprite = _make_sandbox()

    responses = sb.upload_files([("relative.txt", b"aaa")])

    assert responses[0].error == "invalid_path"
    mock_sprite.filesystem.return_value.__truediv__.assert_not_called()


def test_download_relative_path_returns_invalid_path() -> None:
    sb, mock_sprite = _make_sandbox()

    responses = sb.download_files(["relative/path.txt"])

    assert responses[0].content is None
    assert responses[0].error == "invalid_path"
    mock_sprite.filesystem.return_value.__truediv__.assert_not_called()
