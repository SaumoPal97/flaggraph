import json
from pathlib import Path

from flaggraph.setup_agent import setup

ROOT = Path(__file__).resolve().parent.parent


def test_explicit_agents_write_their_configs(tmp_path):
    for agent in ("claude-code", "cursor", "vscode"):
        setup(tmp_path, agent=agent, portable=True)
    assert json.loads((tmp_path / ".mcp.json").read_text())["mcpServers"]["flaggraph"]["command"] == "flaggraph"
    assert (tmp_path / ".claude/skills/flag-cleanup/SKILL.md").exists()
    assert "flaggraph" in json.loads((tmp_path / ".cursor/mcp.json").read_text())["mcpServers"]
    vs = json.loads((tmp_path / ".vscode/mcp.json").read_text())["servers"]["flaggraph"]
    assert vs["type"] == "stdio" and "${workspaceFolder}" in vs["args"]


def test_existing_mcp_config_is_merged_not_replaced(tmp_path):
    (tmp_path / ".mcp.json").write_text(json.dumps({"mcpServers": {"other": {"command": "x"}}}))
    setup(tmp_path, agent="claude-code", portable=True)
    servers = json.loads((tmp_path / ".mcp.json").read_text())["mcpServers"]
    assert set(servers) == {"other", "flaggraph"}


def test_github_action_pins_version(tmp_path):
    setup(tmp_path, agent="claude-code", github_action=True)
    wf = (tmp_path / ".github/workflows/flaggraph-cleanup.yml").read_text()
    assert "__VERSION__" not in wf and "anthropics/claude-code-action@v1" in wf


def test_plugin_skill_matches_package_template():
    assert (ROOT / "claude-plugin/skills/flag-cleanup/SKILL.md").read_text() == (
        ROOT / "flaggraph/templates/SKILL.md"
    ).read_text()


def test_codex_and_windsurf_global_configs(tmp_path):
    from flaggraph.setup_agent import setup_codex, setup_windsurf

    codex = tmp_path / "codex.toml"
    codex.write_text('model = "x"\n\n[mcp_servers.flaggraph]\ncommand = "old"\n\n[mcp_servers.other]\ncommand = "y"\n')
    setup_codex(tmp_path, portable=True, config=codex)
    text = codex.read_text()
    assert text.count("[mcp_servers.flaggraph]") == 1 and '"old"' not in text
    assert "[mcp_servers.other]" in text and 'model = "x"' in text and (tmp_path / "codex.toml.bak").exists()
    ws = tmp_path / "windsurf.json"
    setup_windsurf(tmp_path, portable=True, config=ws)
    assert json.loads(ws.read_text())["mcpServers"]["flaggraph"]["command"] == "flaggraph"
