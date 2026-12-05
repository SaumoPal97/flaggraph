### Changed

- Agent integration is tool-neutral: the Set up page and README lead with "any MCP client", with Cursor,
  VS Code (Copilot), Codex, Windsurf, Claude Code and Claude Desktop as equal examples. The copied prompt is
  a plain instruction to use the flaggraph MCP tools instead of a Claude-specific skill.

### Added

- `flaggraph setup codex` and `flaggraph setup windsurf` (global configs, backed up first; never touched by
  plain `flaggraph setup`).
