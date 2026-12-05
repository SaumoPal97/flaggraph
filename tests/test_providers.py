from flaggraph.providers import convert

LD = {
    "items": [
        {
            "key": "done",
            "kind": "boolean",
            "variations": [{"value": True}, {"value": False}],
            "environments": {
                "production": {
                    "on": True,
                    "fallthrough": {"variation": 0},
                    "rules": [],
                    "targets": [],
                    "lastModified": 1700000000000,
                }
            },
        },
        {
            "key": "killed",
            "kind": "boolean",
            "variations": [{"value": True}, {"value": False}],
            "environments": {"production": {"on": False, "offVariation": 1, "lastModified": 1700000000000}},
        },
        {
            "key": "rolling",
            "kind": "boolean",
            "variations": [{"value": True}, {"value": False}],
            "environments": {
                "production": {
                    "on": True,
                    "fallthrough": {
                        "rollout": {
                            "variations": [{"variation": 0, "weight": 50000}, {"variation": 1, "weight": 50000}]
                        }
                    },
                }
            },
        },
        {
            "key": "targeted",
            "kind": "boolean",
            "variations": [{"value": True}, {"value": False}],
            "environments": {"production": {"on": True, "fallthrough": {"variation": 0}, "rules": [{"variation": 1}]}},
        },
    ]
}

GB = {
    "features": [
        {
            "id": "gb-on",
            "valueType": "boolean",
            "defaultValue": "true",
            "dateUpdated": "2026-01-02T00:00:00Z",
            "environments": {"production": {"enabled": True, "rules": []}},
        },
        {
            "id": "gb-off",
            "valueType": "boolean",
            "defaultValue": "true",
            "environments": {"production": {"enabled": False}},
        },
        {
            "id": "gb-exp",
            "valueType": "boolean",
            "defaultValue": "false",
            "environments": {"production": {"enabled": True, "rules": [{"type": "experiment", "enabled": True}]}},
        },
    ]
}

UNLEASH = {
    "features": [{"name": "u-full", "createdAt": "2025-01-01"}, {"name": "u-half"}, {"name": "u-off"}],
    "featureEnvironments": [
        {"featureName": "u-full", "environment": "production", "enabled": True},
        {"featureName": "u-half", "environment": "production", "enabled": True},
        {"featureName": "u-off", "environment": "production", "enabled": False},
    ],
    "featureStrategies": [
        {
            "featureName": "u-full",
            "environment": "production",
            "name": "flexibleRollout",
            "parameters": {"rollout": "100"},
            "constraints": [],
        },
        {
            "featureName": "u-half",
            "environment": "production",
            "name": "flexibleRollout",
            "parameters": {"rollout": "50"},
            "constraints": [],
        },
    ],
}


def served(provider, data):
    return {f["key"]: f["served_value"] for f in convert(provider, data, "production")["flags"]}


def test_launchdarkly():
    assert served("launchdarkly", LD) == {"done": True, "killed": False, "rolling": None, "targeted": None}


def test_growthbook():
    assert served("growthbook", GB) == {"gb-on": True, "gb-off": False, "gb-exp": None}


def test_unleash():
    assert served("unleash", UNLEASH) == {"u-full": True, "u-half": None, "u-off": False}


GRAFANA = {
    "items": [
        {
            "metadata": {"name": "shipped", "creationTimestamp": "2025-01-01T00:00:00Z"},
            "spec": {"stage": "GA", "expression": "true"},
        },
        {
            "metadata": {"name": "optin", "creationTimestamp": "2025-01-01T00:00:00Z"},
            "spec": {"stage": "GA", "expression": "false"},
        },
        {
            "metadata": {"name": "trial", "creationTimestamp": "2025-01-01T00:00:00Z"},
            "spec": {"stage": "experimental", "expression": "false"},
        },
        {
            "metadata": {
                "name": "dropped",
                "creationTimestamp": "2025-01-01T00:00:00Z",
                "deletionTimestamp": "2026-10-16T00:00:00Z",
            },
            "spec": {"stage": "experimental", "expression": "false", "codeowner": "@grafana/x"},
        },
        {
            "metadata": {"name": "old", "creationTimestamp": "2024-01-01T00:00:00Z"},
            "spec": {"stage": "deprecated", "expression": "false"},
        },
    ]
}


def test_grafana():
    assert served("grafana", GRAFANA) == {"shipped": True, "optin": None, "trial": None, "dropped": False, "old": False}
    dropped = next(f for f in convert("grafana", GRAFANA, "production")["flags"] if f["key"] == "dropped")
    assert dropped["last_changed"] == "2026-10-16" and "marked for deletion" in dropped["description"]
