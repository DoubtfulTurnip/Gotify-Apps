#!/usr/bin/env python3
"""Require the pinned scanner's Android SBOM to cover actual release artifacts."""
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

bom_path, inventory_path, report_path = map(Path, sys.argv[1:4])
bom = json.loads(bom_path.read_text(encoding="utf-8"))
assert bom.get("bomFormat") == "CycloneDX" and bom.get("specVersion") == "1.6"
expected = {
    line.removeprefix("GOTIFY_RUNTIME ").strip()
    for line in inventory_path.read_text(encoding="utf-8").splitlines()
    if line.startswith("GOTIFY_RUNTIME ")
}
assert len(expected) >= 10, "Unexpectedly empty or incomplete Android runtime inventory"
for coordinate in expected:
    assert re.fullmatch(r"[^:\s]+:[^:\s]+:[^:\s]+", coordinate), "Invalid resolved artifact coordinate"


def components(items):
    for item in items:
        yield item
        yield from components(item.get("components", []))


resolved = set()
for item in components(bom.get("components", [])):
    purl = item.get("purl", "")
    if not purl.startswith("pkg:maven/"):
        continue
    path = unquote(purl.split("?", 1)[0].split("#", 1)[0].removeprefix("pkg:maven/"))
    if "@" not in path or "/" not in path:
        continue
    name, version = path.rsplit("@", 1)
    group, artifact = name.rsplit("/", 1)
    resolved.add(f"{group}:{artifact}:{version}")
missing = sorted(expected - resolved)
report = {
    "scanner": "@cyclonedx/cdxgen@12.9.3",
    "configuration": ":app:releaseRuntimeClasspath",
    "runtime_artifacts": len(expected),
    "covered_runtime_artifacts": len(expected & resolved),
    "missing_runtime_artifacts": missing,
    "scanner_maven_components": len(resolved),
    "runtime_coordinates": sorted(expected),
}
report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
print(f"Android runtime artifact coverage: {len(expected & resolved)}/{len(expected)}")
if missing:
    print("Missing runtime coordinates: " + ", ".join(missing))
    raise SystemExit(1)
