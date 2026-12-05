"""React patterns found on the Unleash frontend: &&, early return, lazy(), default imports, path aliases."""

import json

from conftest import index

from flaggraph import analysis

FILES = {
    "src/hooks/useUiFlag.ts": "export const useUiFlag = (k: string) => false;\n",
    "src/component/Page.tsx": """import { useUiFlag } from 'hooks/useUiFlag';
import Banner from './Banner.tsx';
import { lazy } from 'react';

const LazyNewPanel = lazy(() => import('./panels.tsx').then((m) => ({ default: m.NewPanel })));

export const Page = () => {
    const showBanner = useUiFlag('newBanner');
    return (
        <div>
            {showBanner && <Banner />}
            <LazyNewPanel />
        </div>
    );
};
""",
    "src/component/Banner.tsx": "const Banner = () => <p>hi</p>;\nexport default Banner;\n",
    # Grafana-style: flags are properties of config.featureToggles
    "src/component/Nav.tsx": """import { config } from 'core/config';

export const Nav = () => {
    const { newNav, oldSearch: legacySearch } = config.featureToggles;
    if (!config.featureToggles.megaMenu) {
        return null;
    }
    const sync = config.featureToggles['alerting.sync'] && <Sync />;
    return newNav ? <NewNav /> : <OldNav search={legacySearch} />;
};

const NewNav = () => <nav />;
const OldNav = (p: any) => <nav />;
const Sync = () => <span />;
""",
    "src/component/panels.tsx": """import { useUiFlag } from 'hooks/useUiFlag';

export const NewPanel = () => {
    const enabled = useUiFlag('newPanel');
    if (!enabled) {
        return null;
    }
    return <Chart />;
};

const Chart = () => <svg />;
""",
}

FLAGS = {
    "exported_at": "2026-12-06",
    "flags": [
        {"key": "newBanner", "on": True, "rollout_percent": 0, "served_value": False, "last_changed": "2026-01-01"},
        {"key": "newPanel", "on": True, "rollout_percent": 0, "served_value": False, "last_changed": "2026-01-01"},
        {"key": "newNav", "on": True, "rollout_percent": 100, "served_value": True, "last_changed": "2026-01-01"},
        {"key": "megaMenu", "on": True, "rollout_percent": 100, "served_value": True, "last_changed": "2026-01-01"},
        {
            "key": "alerting.sync",
            "on": False,
            "rollout_percent": 0,
            "served_value": False,
            "last_changed": "2026-01-01",
        },
    ],
}


def build(tmp_path):
    repo = tmp_path / "app"
    for rel, text in FILES.items():
        (repo / rel).parent.mkdir(parents=True, exist_ok=True)
        (repo / rel).write_text(text)
    (repo / "flags.json").write_text(json.dumps(FLAGS))
    return index(repo, tmp_path, accessors=["useUiFlag"])


def test_and_guard_and_default_import(tmp_path):
    db = build(tmp_path)
    p = analysis.plan(db, "newBanner")
    assert any(s["kind"] == "unwrap_branch" and "&&" in s["text"] for s in p["steps"])
    assert "src/component/Banner.tsx::Banner" in p["orphans"]


def test_early_return_kills_rest_of_component(tmp_path):
    db = build(tmp_path)
    p = analysis.plan(db, "newPanel")
    step = next(s for s in p["steps"] if s["kind"] == "remove_branch")
    assert "early return always fires" in step["text"]
    assert "src/component/panels.tsx::Chart" in p["orphans"]


def test_lazy_named_import_is_followed(tmp_path):
    db = build(tmp_path)
    callers = analysis.rows(db, "MATCH (c:Function)-[:CALLS]->(g:Function {name: 'NewPanel'}) RETURN c.name AS caller")
    assert [c["caller"] for c in callers] == ["Page"]


def test_flag_object_properties_destructuring_and_subscripts(tmp_path):
    db = build(tmp_path)
    reads = {
        r["key"] for r in analysis.rows(db, "MATCH (:Function)-[:READS_FLAG]->(f:Flag) RETURN DISTINCT f.key AS key")
    }
    assert {"newNav", "oldSearch", "megaMenu", "alerting.sync"} <= reads
    assert "isEnabled" not in reads  # a method call on a flag client is not a flag
    nav = analysis.plan(db, "newNav")
    assert "src/component/Nav.tsx::OldNav" in nav["orphans"]
    mega = analysis.plan(db, "megaMenu")
    assert any("early return never fires" in s["text"] for s in mega["steps"])
    sync = analysis.plan(db, "alerting.sync")
    assert "src/component/Nav.tsx::Sync" in sync["orphans"]
