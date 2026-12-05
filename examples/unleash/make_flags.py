"""Build a what-if flags.json for the Unleash open-source repo.

Unleash Cloud's real flag settings live in Unleash's own (private) instance, so
this uses what the public repository does say: each flag's default value in
`src/lib/types/experimental.ts`, and the date its definition last changed
(`git blame`). The result answers "what would we delete if every flag were
retired at its open-source default?" It is a stress test of the analysis on a
real codebase, not a claim about what Unleash ships.

Usage: python make_flags.py /path/to/unleash > flags.json
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from datetime import UTC, date, datetime
from pathlib import Path

REL = "src/lib/types/experimental.ts"
KEY = re.compile(r"^    (\w+):\s*(.*)$")


def definitions(text: str) -> dict[str, tuple[int, int, bool]]:
    """flag -> (first line, last line, default value) from the `flags: IFlags = {` block."""
    lines = text.splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith("const flags: IFlags = {"))
    out: dict[str, list] = {}
    current = None
    for i in range(start + 1, len(lines)):
        line = lines[i]
        if line.startswith("};"):
            break
        m = KEY.match(line)
        if m:
            current = m.group(1)
            out[current] = [i + 1, i + 1, line]
        elif current:
            out[current][1] = i + 1
            out[current][2] += "\n" + line
    result = {}
    for key, (a, b, body) in out.items():
        if "enabled:" in body:
            body = body.split("enabled:", 1)[1]
        defaults = re.findall(r"\b(true|false)\b", body)
        result[key] = (a, b, defaults[-1] == "true" if defaults else False)
    return result


def last_changed(repo: Path, a: int, b: int) -> str:
    out = subprocess.run(
        ["git", "-C", str(repo), "blame", "--line-porcelain", "-L", f"{a},{b}", REL],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    times = [int(l.split()[1]) for l in out.splitlines() if l.startswith("committer-time ")]
    return datetime.fromtimestamp(max(times), UTC).date().isoformat()


def main(repo: Path) -> None:
    defs = definitions((repo / REL).read_text())
    flags = []
    for key, (a, b, default) in sorted(defs.items()):
        flags.append(
            {
                "key": key,
                "description": f"Open-source default: {str(default).lower()} ({REL}:{a})",
                "on": True,
                "rollout_percent": 100 if default else 0,
                "served_value": default,
                "last_changed": last_changed(repo, a, b),
            }
        )
    json.dump(
        {"source": f"Unleash OSS defaults, {REL}", "exported_at": date.today().isoformat(), "flags": flags},
        sys.stdout,
        indent=2,
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]))
