import shutil
from pathlib import Path

import pytest

from flaggraph.indexer import build_graph
from flaggraph.store import write_graph

DEMO = Path(__file__).resolve().parent.parent / "examples" / "acme-shop"


def index(repo: Path, tmp: Path, name: str = "graph.rl", **kw):
    flags = kw.pop("flags", repo / "flags.json")
    return write_graph(build_graph(repo, flags, **kw), tmp / name)


@pytest.fixture
def demo_copy(tmp_path) -> Path:
    dst = tmp_path / "acme-shop"
    shutil.copytree(DEMO, dst, ignore=shutil.ignore_patterns(".flaggraph"))
    return dst


@pytest.fixture
def demo_db(demo_copy, tmp_path):
    db = index(demo_copy, tmp_path)
    yield db
    db.close()
