.PHONY: check lint fmt test demo viewer

check: lint test

lint:
	ruff check .
	ruff format --check flaggraph tests

fmt:
	ruff format flaggraph tests
	ruff check --fix .

test:
	pytest -q

demo:
	flaggraph --repo examples/acme-shop index
	flaggraph --repo examples/acme-shop stale
	flaggraph --repo examples/acme-shop plan new-checkout-pipeline

viewer:
	flaggraph --repo examples/acme-shop index
	flaggraph --repo examples/acme-shop export --no-plans --out viewer/data/acme-shop.json --name "acme-shop (demo)"
	python3 -m http.server 8765 --directory viewer
