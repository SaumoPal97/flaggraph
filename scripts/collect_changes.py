"""Fold the fragments in .changes/ into CHANGELOG.md under a new version, then delete them.

    python scripts/collect_changes.py 0.3.0

Each fragment is a markdown file with one or more "### Added|Changed|Fixed|Removed" headings,
like the ones Relate keeps in its own .changes/ folder.
"""

import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ORDER = ["Added", "Changed", "Fixed", "Removed"]

version = sys.argv[1]
fragments = sorted(p for p in (ROOT / ".changes").glob("*.md") if p.name != "README.md")
if not fragments:
    sys.exit("no fragments in .changes/")
sections: dict[str, list[str]] = {k: [] for k in ORDER}
for frag in fragments:
    for head, body in re.findall(r"^### (\w+)\n(.*?)(?=^### |\Z)", frag.read_text(), re.M | re.S):
        sections.setdefault(head, []).append(body.strip())
block = f"## [{version}] — {date.today().isoformat()}\n\n" + "\n\n".join(
    f"### {k}\n\n" + "\n".join(v) for k, v in sections.items() if v
)
log = ROOT / "CHANGELOG.md"
text = log.read_text()
log.write_text(text.replace("## [Unreleased]\n", f"## [Unreleased]\n\n{block}\n", 1))
for frag in fragments:
    frag.unlink()
print(f"CHANGELOG.md: added {version} from {len(fragments)} fragment(s)")
