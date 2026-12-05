"""Turn a flag service's API export into FlagGraph's `flags.json`.

FlagGraph only needs, per flag: is it on, which value does everyone get (if only
one), and when was it last changed. Every provider stores that differently; the
converters below read the JSON each provider's REST API returns, so the export
is one `curl` away:

  launchdarkly  GET https://app.launchdarkly.com/api/v2/flags/{project}?env={env}
  growthbook    GET https://api.growthbook.io/api/v1/features
  unleash       POST {unleash}/api/admin/features-batch/export   (feature export)
  grafana       pkg/services/featuremgmt/toggles_gen.json in a Grafana checkout (or any app using its registry)

The converters follow the providers' documented response shapes and are
covered by fixture tests; anything they cannot classify becomes "varies"
(rollout_percent null), which FlagGraph always keeps.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any


def _day(value: Any) -> str | None:
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):  # epoch milliseconds
        return datetime.fromtimestamp(value / 1000, UTC).date().isoformat()
    return str(value)[:10]


def _flag(key, description, on, served, last_changed, created=None) -> dict:
    single = served is not None
    return {
        "key": key,
        "description": description or "",
        "on": bool(on),
        "rollout_percent": (100 if served else 0) if single else None,
        "served_value": served,
        "last_changed": last_changed,
        "created": created,
    }


def from_launchdarkly(data: dict, environment: str) -> list[dict]:
    out = []
    for f in data.get("items", []):
        if f.get("archived") or f.get("kind", "boolean") != "boolean":
            continue
        variations = [v.get("value") for v in f.get("variations", [])]
        env = (f.get("environments") or {}).get(environment, {})
        served = None
        if not env.get("on", False):
            off = env.get("offVariation", f.get("offVariation"))
            served = variations[off] if isinstance(off, int) and off < len(variations) else False
        else:
            ft = env.get("fallthrough") or {}
            targeted = env.get("rules") or env.get("targets") or env.get("contextTargets") or env.get("prerequisites")
            if not targeted and isinstance(ft.get("variation"), int):
                served = variations[ft["variation"]]
            elif not targeted and ft.get("rollout"):
                weights = [w for w in ft["rollout"].get("variations", []) if w.get("weight", 0) > 0]
                if len(weights) == 1:
                    served = variations[weights[0]["variation"]]
        out.append(
            _flag(
                f["key"],
                f.get("description") or f.get("name"),
                env.get("on", False),
                served,
                _day(env.get("lastModified") or f.get("creationDate")),
                _day(f.get("creationDate")),
            )
        )
    return out


def from_growthbook(data: dict, environment: str) -> list[dict]:
    out = []
    for f in data.get("features", []):
        if f.get("archived") or f.get("valueType", "boolean") != "boolean":
            continue
        env = (f.get("environments") or {}).get(environment, {})
        default = str(f.get("defaultValue", "false")).lower() == "true"
        served = None
        if not env.get("enabled", False):
            served = False
        else:
            rules = [r for r in env.get("rules", []) if r.get("enabled", True)]
            if not rules:
                served = default
            elif all(
                r.get("type") == "force" and not r.get("condition") and not r.get("savedGroups") for r in rules
            ) or all(
                r.get("type") == "rollout" and not r.get("condition") and float(r.get("coverage", 0)) >= 1
                for r in rules
            ):
                served = str(rules[0].get("value", "false")).lower() == "true"
        out.append(
            _flag(
                f["id"],
                f.get("description"),
                env.get("enabled", False),
                served,
                _day(f.get("dateUpdated")),
                _day(f.get("dateCreated")),
            )
        )
    return out


def from_unleash(data: dict, environment: str) -> list[dict]:
    enabled = {
        (e["featureName"], e["environment"]): e.get("enabled", False) for e in data.get("featureEnvironments", [])
    }
    strategies: dict[str, list[dict]] = {}
    for s in data.get("featureStrategies", []):
        if s.get("environment") == environment and not s.get("disabled", False):
            strategies.setdefault(s["featureName"], []).append(s)
    out = []
    for f in data.get("features", []):
        if f.get("archived"):
            continue
        name = f["name"]
        on = enabled.get((name, environment), False)
        served = None
        if not on:
            served = False
        else:
            strats = strategies.get(name, [])
            full = [
                s
                for s in strats
                if not s.get("constraints")
                and not s.get("segments")
                and (
                    s.get("name") == "default"
                    or (
                        s.get("name") == "flexibleRollout"
                        and str((s.get("parameters") or {}).get("rollout", "0")) == "100"
                    )
                )
            ]
            if not strats or full:
                served = True
        # The export carries no last-modified time, so age counts from creation. Check `flaggraph plan`
        # output against Unleash's own lifecycle view before removing a young-looking flag.
        out.append(_flag(name, f.get("description"), on, served, _day(f.get("createdAt")), _day(f.get("createdAt"))))
    return out


def from_grafana(data: dict, environment: str) -> list[dict]:
    """Grafana's generated toggle registry. A toggle marked for deletion, a GA toggle on by default, or a
    deprecated one serves its default to everyone (operators can still override it in grafana.ini, which is
    why plans should be reviewed). Experimental and preview toggles vary."""
    out = []
    for item in data.get("items", []):
        meta, spec = item.get("metadata", {}), item.get("spec", {})
        stage, default = spec.get("stage"), str(spec.get("expression", "false")).lower() == "true"
        deleted = _day(meta.get("deletionTimestamp"))
        served = (
            default
            if (deleted or stage in ("GA", "deprecated")) and (deleted or stage == "deprecated" or default)
            else None
        )
        note = f"{spec.get('description', '')} [{stage}, owner {spec.get('codeowner', '?')}"
        note += f", marked for deletion {deleted}]" if deleted else "]"
        out.append(
            _flag(
                meta.get("name"),
                note,
                True,
                served,
                deleted or _day(meta.get("creationTimestamp")),
                _day(meta.get("creationTimestamp")),
            )
        )
    return out


PROVIDERS = {
    "launchdarkly": from_launchdarkly,
    "growthbook": from_growthbook,
    "unleash": from_unleash,
    "grafana": from_grafana,
}


def convert(provider: str, data: dict, environment: str) -> dict:
    flags = PROVIDERS[provider](data, environment)
    return {"source": f"{provider} ({environment})", "exported_at": date.today().isoformat(), "flags": flags}
