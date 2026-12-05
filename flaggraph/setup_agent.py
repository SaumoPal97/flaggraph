"""`flaggraph setup [agent]`: wire FlagGraph's MCP server into the coding agents on this machine.

FlagGraph is a plain MCP server, so any MCP client can use it. With no agent named, `setup` detects the
common ones and configures every project-level one it finds (Cursor, VS Code, Claude Code). Codex, Windsurf
and Claude Desktop keep one global config for all projects, so they are only written when named explicitly.

  claude-code     .mcp.json + .claude/skills/flag-cleanup/SKILL.md (+ --github-action: weekly cleanup workflow)
  cursor          .cursor/mcp.json
  vscode          .vscode/mcp.json
  codex           ~/.codex/config.toml [mcp_servers.flaggraph] (backed up first)
  windsurf        ~/.codeium/windsurf/mcp_config.json (backed up first)
  claude-desktop  claude_desktop_config.json (backed up first)
Global configs point at this repo's absolute path.
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import sys
from importlib.resources import files
from pathlib import Path

from . import __version__

AGENTS = ["cursor", "vscode", "claude-code", "codex", "windsurf", "claude-desktop"]
GLOBAL = {"codex", "windsurf", "claude-desktop"}


def _command(portable: bool) -> list[str]:
    if portable:
        return ["flaggraph"]
    exe = shutil.which("flaggraph")
    return [exe] if exe else [sys.executable, "-m", "flaggraph"]


def desktop_config_path() -> Path:
    system = platform.system()
    if system == "Darwin":
        return Path.home() / "Library/Application Support/Claude/claude_desktop_config.json"
    if system == "Windows":
        return Path(os.environ.get("APPDATA", Path.home())) / "Claude/claude_desktop_config.json"
    return Path.home() / ".config/Claude/claude_desktop_config.json"


def detect(repo: Path) -> dict[str, str]:
    """agent -> why we think it is installed"""
    found = {}
    if shutil.which("claude") or (Path.home() / ".claude").exists():
        found["claude-code"] = "`claude` on PATH" if shutil.which("claude") else "~/.claude exists"
    if (repo / ".cursor").exists() or (Path.home() / ".cursor").exists() or shutil.which("cursor"):
        found["cursor"] = "Cursor settings found"
    if (repo / ".vscode").exists() or shutil.which("code"):
        found["vscode"] = "VS Code found"
    if shutil.which("codex") or (Path.home() / ".codex").exists():
        found["codex"] = "Codex CLI found"
    if (Path.home() / ".codeium" / "windsurf").exists():
        found["windsurf"] = "Windsurf settings found"
    if desktop_config_path().parent.exists():
        found["claude-desktop"] = f"{desktop_config_path().parent}"
    return found


def _merge_json(path: Path, key: str, name: str, entry: dict) -> None:
    cfg = json.loads(path.read_text()) if path.exists() and path.read_text().strip() else {}
    cfg.setdefault(key, {})[name] = entry
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(cfg, indent=2) + "\n")


def setup_claude_code(repo: Path, github_action: bool = False, portable: bool = False) -> list[str]:
    written = []
    portable = portable or github_action  # CI runners need the plain command, not this machine's path
    cmd = _command(portable)
    _merge_json(
        repo / ".mcp.json", "mcpServers", "flaggraph", {"command": cmd[0], "args": [*cmd[1:], "--repo", ".", "mcp"]}
    )
    written.append(".mcp.json")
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


def setup_cursor(repo: Path, portable: bool = False) -> list[str]:
    cmd = _command(portable)
    _merge_json(
        repo / ".cursor" / "mcp.json",
        "mcpServers",
        "flaggraph",
        {"command": cmd[0], "args": [*cmd[1:], "--repo", ".", "mcp"]},
    )
    return [".cursor/mcp.json"]


def setup_vscode(repo: Path, portable: bool = False) -> list[str]:
    cmd = _command(portable)
    entry = {"type": "stdio", "command": cmd[0], "args": [*cmd[1:], "--repo", "${workspaceFolder}", "mcp"]}
    _merge_json(repo / ".vscode" / "mcp.json", "servers", "flaggraph", entry)
    return [".vscode/mcp.json"]


def setup_claude_desktop(repo: Path, portable: bool = False) -> list[str]:
    path = desktop_config_path()
    if path.exists():
        _backup(path)
    cmd = _command(portable)
    _merge_json(
        path, "mcpServers", "flaggraph", {"command": cmd[0], "args": [*cmd[1:], "--repo", str(repo.resolve()), "mcp"]}
    )
    return [str(path)]


def _backup(path: Path) -> None:
    if path.exists():
        shutil.copy2(path, path.with_name(path.name + ".bak"))


def setup_codex(repo: Path, portable: bool = False, config: Path | None = None) -> list[str]:
    path = config or Path.home() / ".codex" / "config.toml"
    _backup(path)
    cmd = _command(portable)
    args = [*cmd[1:], "--repo", str(repo.resolve()), "mcp"]
    block = f"[mcp_servers.flaggraph]\ncommand = {json.dumps(cmd[0])}\nargs = {json.dumps(args)}\n"
    text = path.read_text() if path.exists() else ""
    lines, out, skipping = text.splitlines(keepends=True), [], False
    for line in lines:  # drop an existing [mcp_servers.flaggraph] table, keep everything else
        if line.strip().startswith("["):
            skipping = line.strip() == "[mcp_servers.flaggraph]"
        if not skipping:
            out.append(line)
    body = "".join(out).rstrip()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text((body + "\n\n" if body else "") + block)
    return [str(path)]


def setup_windsurf(repo: Path, portable: bool = False, config: Path | None = None) -> list[str]:
    path = config or Path.home() / ".codeium" / "windsurf" / "mcp_config.json"
    _backup(path)
    cmd = _command(portable)
    _merge_json(
        path, "mcpServers", "flaggraph", {"command": cmd[0], "args": [*cmd[1:], "--repo", str(repo.resolve()), "mcp"]}
    )
    return [str(path)]


def setup(repo: Path, agent: str = "auto", github_action: bool = False, portable: bool = False) -> dict:
    """Returns {"configured": {agent: [files]}, "detected": {...}, "skipped": {agent: reason}}"""
    found = detect(repo)
    if agent == "auto":
        targets = [a for a in ("cursor", "vscode", "claude-code") if a in found] or ["cursor"]
    else:
        targets = [agent]
    out = {"configured": {}, "detected": found, "skipped": {}}
    for a in targets:
        if a == "claude-code":
            out["configured"][a] = setup_claude_code(repo, github_action, portable)
        elif a == "cursor":
            out["configured"][a] = setup_cursor(repo, portable)
        elif a == "vscode":
            out["configured"][a] = setup_vscode(repo, portable)
        elif a == "codex":
            out["configured"][a] = setup_codex(repo, portable)
        elif a == "windsurf":
            out["configured"][a] = setup_windsurf(repo, portable)
        elif a == "claude-desktop":
            out["configured"][a] = setup_claude_desktop(repo, portable)
    if agent == "auto":
        for a in sorted(GLOBAL & set(found)):
            out["skipped"][a] = f"global config: run `flaggraph setup {a}` to add it"
    return out
