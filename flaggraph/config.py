"""Per-repo settings: `.flaggraph.toml` at the repo root, overridden by CLI flags.

# .flaggraph.toml
flags = "flags.json"            # flag-state export (see `flaggraph import`)
include = ["frontend/src"]      # folders to index (default: the whole repo)
accessors = ["useUiFlag"]       # extra flag-reading functions, added to the built-in SDK list
flag_objects = ["appFlags"]     # objects whose properties are flags (featureToggles / *FeatureFlags are built in)
stale_days = 30                 # unchanged for this long + one value served = stale
"""

from __future__ import annotations

import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from .indexer import DEFAULT_ACCESSORS

CONFIG_FILE = ".flaggraph.toml"


@dataclass
class Settings:
    repo: Path
    flags: Path
    include: list[str] = field(default_factory=lambda: ["."])
    accessors: list[str] = field(default_factory=lambda: list(DEFAULT_ACCESSORS))
    stale_days: int = 30
    flag_objects: list[str] = field(default_factory=list)


def load_settings(
    repo: str | Path,
    flags: str | None = None,
    accessors: list[str] | None = None,
    include: list[str] | None = None,
    stale_days: int | None = None,
    flag_objects: list[str] | None = None,
) -> Settings:
    repo = Path(repo)
    cfg: dict = {}
    path = repo / CONFIG_FILE
    if path.exists():
        cfg = tomllib.loads(path.read_text())
    extra = list(cfg.get("accessors", [])) + list(accessors or [])
    return Settings(
        repo=repo,
        flags=Path(flags) if flags else repo / cfg.get("flags", "flags.json"),
        include=include or cfg.get("include", ["."]),
        accessors=list(dict.fromkeys(DEFAULT_ACCESSORS + extra)),
        stale_days=stale_days if stale_days is not None else int(cfg.get("stale_days", 30)),
        flag_objects=list(dict.fromkeys(list(cfg.get("flag_objects", [])) + list(flag_objects or []))),
    )
