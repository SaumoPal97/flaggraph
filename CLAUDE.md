# FlagGraph: notes for coding agents

Python 3.11+, package in `flaggraph/`, tests in `tests/`, browser app in `viewer/` (no build step).

* `make check` runs `ruff check .`, `ruff format --check flaggraph tests` and `pytest -q`. Run it before finishing.
* The graph schema is documented in `README.md` ("How the graph works"); `flaggraph/indexer.py` creates it,
  `flaggraph/analysis.py` and `flaggraph/verify.py` only query it.
* Relate Python connections are thread-affine: keep MCP tools `async` so they run on the event-loop thread.
* Relate drops null properties on `SET n = map`; read optional properties with `.get()`.
* Every analysis change needs a test with a small TypeScript fixture (see `tests/test_react.py`).
* User-visible changes add a fragment in `.changes/`, never a direct `CHANGELOG.md` edit.
* After changing the demo or the analysis, regenerate the viewer data:
  `flaggraph --repo examples/acme-shop index && flaggraph --repo examples/acme-shop export --out viewer/data/acme-shop.json --name "acme-shop (demo)"`.
