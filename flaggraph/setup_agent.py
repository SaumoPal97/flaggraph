"""`flaggraph setup claude-code`: wire FlagGraph into Claude Code for one repository.

Writes, inside the target repo:
  .mcp.json                                   the flaggraph MCP server (merged into an existing file)
  .claude/skills/flag-cleanup/SKILL.md        the plan -> edit -> verify workflow
  .github/workflows/flaggraph-cleanup.yml     optional: weekly cleanup PRs via claude-code-action
"""

from __future__ import annotations

import json
import shutil
import sys
from importlib.resources import files
from pathlib import Path

from . import __version__


def _server_entry() -> dict:
    exe = shutil.which("flaggraph")
    if exe:
        return {"command": exe, "args": ["--repo", ".", "mcp"]}
    return {"command": sys.executable, "args": ["-m", "flaggraph", "--repo", ".", "mcp"]}


def setup_claude_code(repo: Path, github_action: bool = False, portable: bool = False) -> list[str]:
    written = []
    mcp_path = repo / ".mcp.json"
    cfg = json.loads(mcp_path.read_text()) if mcp_path.exists() else {}
    portable = portable or github_action  # CI runners need the plain command, not this machine's path
    entry = {"command": "flaggraph", "args": ["--repo", ".", "mcp"]} if portable else _server_entry()
    cfg.setdefault("mcpServers", {})["flaggraph"] = entry
    mcp_path.write_text(json.dumps(cfg, indent=2) + "\n")
    written.append(str(mcp_path.relative_to(repo)))

    templates = files("flaggraph") / "templates"
    skill = repo / ".claude" / "skills" / "flag-cleanup" / "SKILL.md"
    skill.parent.mkdir(parents=True, exist_ok=True)
    skill.write_text((templates / "SKILL.md").read_text())
    written.append(str(skill.relative_to(repo)))

    if github_action:
        wf = repo / ".github" / "workflows" / "flaggraph-cleanup.yml"
        wf.parent.mkdir(parents=True, exist_ok=True)
        wf.write_text((templates / "flaggraph-cleanup.yml").read_text().replace("__VERSION__", __version__))
        written.append(str(wf.relative_to(repo)))
    return written
