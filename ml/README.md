# Overload ML

Python training code for the progression model and the on-device food classifier.
Managed with [uv](https://docs.astral.sh/uv/). Python is pinned to 3.12 (`.python-version`).

```sh
uv sync                    # create .venv and install locked deps
uv run ruff check          # lint
uv run ruff format --check # formatting
uv run pytest              # tests
```
