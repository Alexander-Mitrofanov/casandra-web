#!/usr/bin/env python3
"""Offline verification of CasAndra publication assets. No CLI, network or job execution."""

from __future__ import annotations

import argparse
import ast
import hashlib
import io
import json
import re
import sys
import zipfile
from collections import Counter
from html import unescape
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
# This file is the independent review boundary. Change the lock only after a new audit.
PIN = "54c45cd339c1ec6c3f440be6e87b8673562bef6a8811a201762fae7223589585"
PROTEIN = {"annotate_cas_genes", "classify_cassette"}


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path, digest=None):
    require(path.is_file() and not path.is_symlink(), f"Missing or linked file: {path.name}")
    data = path.read_bytes()
    if digest is not None:
        require(sha(data) == digest, f"Checksum mismatch: {path.name}")
    return data


def inventory(folder):
    require(folder.is_dir() and not folder.is_symlink(), f"Invalid directory: {folder.name}")
    names = set()
    for path in folder.rglob("*"):
        require(
            not path.is_symlink() and (path.is_dir() or path.is_file()),
            f"Unexpected linked or special file: {path.name}",
        )
        if path.is_file():
            names.add(path.relative_to(folder).as_posix())
    return names


def private_target(path, root=ROOT):
    """Reject writes into, over or above the files included in a public build."""
    target = path.resolve()
    for name in ("public", "dist"):
        folder = (root / "frontend" / name).resolve()
        require(
            not (target.is_relative_to(folder) or folder.is_relative_to(target)),
            "Use a private staging directory outside frontend/public and frontend/dist",
        )


def release(root=ROOT):
    return json.loads(read(root / "frontend/release.json", PIN))


def verify_version(version, expected):
    model = expected["model"]
    require(
        version.get("service") == "CasAndra Web"
        and version.get("casandra_role") == "authoritative_cas_caller"
        and version.get("crispridentify_role") == "independent_array_overlay"
        and version.get("version") == expected["backend_version"]
        and version.get("api_version") == expected["api_version"]
        and version.get("web_release_id") == expected["production_release_id"]
        and all(
            version.get("casandra_model", {}).get(k) == v and version.get("casandra_" + k) == v
            for k, v in model.items()
        ),
        "Service identity differs from the publication release",
    )


def verify_limits(config):
    # Mirror the public browser check in src/api.js, including older aliases.
    def positive(value):
        return type(value) is int and 0 < value <= 2**53 - 1

    required = ("max_request_bytes", "max_total_bases", "max_record_bases", "max_records")
    numeric = required + (
        "max_sequence_bases",
        "max_total_residues",
        "max_sequence_residues",
        "max_record_residues",
        "max_protein_residues",
        "max_protein_records",
        "max_header_characters",
        "max_protein_request_bytes",
        "retention_seconds",
        "max_artifact_bytes",
        "max_archive_bytes",
        "max_cas_only_request_bytes",
        "max_cas_only_total_bases",
        "max_cas_only_records",
        "max_cas_only_record_bases",
        "max_array_request_bytes",
        "max_array_total_bases",
        "max_array_records",
        "max_array_record_bases",
    )
    require(
        positive(config.get("max_total_bases", config.get("max_sequence_bases")))
        and positive(config.get("max_request_bytes"))
        and positive(config.get("max_records"))
        and all(k not in config or positive(config[k]) for k in numeric)
        and isinstance(config.get("supports_admission_check", False), bool),
        "Service limits are missing or invalid",
    )
    require(
        config.get("casandra_is_authoritative") is True
        and config.get("array_overlay_changes_cas_calls") is False
        and all(
            positive(config.get(key))
            for key in (
                "max_total_residues",
                "max_record_residues",
                "max_protein_records",
                "max_protein_request_bytes",
                "max_header_characters",
                "retention_seconds",
            )
        )
        and config.get("max_protein_residues") == config.get("max_record_residues"),
        "Incomplete or inconsistent service settings",
    )
    policies = config.get("input_policies")
    require(
        isinstance(policies, dict)
        and all(
            isinstance(policies.get(mode), dict)
            and all(positive(policies[mode].get(k)) for k in required)
            for mode in ("cas_only", "with_crispr_arrays")
        ),
        "Service input policies are missing or invalid",
    )

    for name, prefix, arrays in (
        ("cas_only", "max_cas_only_", False),
        ("with_crispr_arrays", "max_array_", True),
    ):
        policy = policies[name]
        when = policy.get("when")
        require(
            isinstance(when, dict)
            and when.get("include_crispr_arrays") is arrays
            and all(
                policy[k] == config.get(prefix + k.removeprefix("max_"))
                and (arrays or policy[k] == config.get(k))
                for k in required
            ),
            "Conflicting input policies",
        )


def verify_metadata(health, version, config, expected):
    verify_version(version, expected)
    verify_limits(config)
    require(
        health.get("service") == config.get("service") == version["service"]
        and health.get("version") == expected["backend_version"]
        and all(health.get(key) == "ok" for key in ("status", "database", "worker")),
        "Health, worker, database or backend mismatch",
    )
    modes = config.get("analysis_modes", [])
    require(
        config.get("api_version") == expected["api_version"]
        and sorted(modes) == sorted(expected["capture"]["modes"]),
        "Wrong API schema or analysis modes",
    )


def result_schema(mode, expected):
    return (
        expected["protein_schema_version"]
        if mode in PROTEIN
        else expected["model"]["schema_version"]
    )


def verify_provenance(summary, mode, expected):
    record = summary.get("provenance")
    model = expected["model"]
    fields = {
        "casandra_program_version": model["program_version"],
        "casandra_bundle_id": model["bundle_id"],
        "casandra_manifest_sha256": model["bundle_manifest_sha256"],
        "casandra_bundle_role": model["bundle_role"],
        "casandra_schema_version": result_schema(mode, expected),
    }
    require(
        summary.get("schema_version") == expected["api_version"]
        and summary.get("analysis_mode") == mode
        and isinstance(record, dict)
        and all(record.get(k) == v for k, v in fields.items()),
        f"{mode}: wrong summary schema or scientific provenance",
    )


def verify_detail(detail, mode, expected):
    model = expected["model"]
    identity = {
        "runtime_version": model["program_version"],
        "bundle_id": model["bundle_id"],
        "bundle_manifest_sha256": model["bundle_manifest_sha256"],
        "specificity_manifest_sha256": expected["specificity_manifest_sha256"],
    }
    require(
        detail.get("schema_version") == expected["interactive_schema_version"]
        and detail.get("analysis_mode") == mode
        and detail.get("release_identity") == identity,
        f"{mode}: wrong feature schema or release identity",
    )
    verify_provenance(detail["summary"], mode, expected)


def check_payload(src, package, count, expected):
    paths = sorted(
        p
        for p in inventory(src / package)
        if "__pycache__" not in p.split("/") and not p.endswith(".pyc")
    )
    lines = [f"{sha(read(src / package / p))}  {package}/{p}\n" for p in paths]
    require(
        len(paths) == count and sha("".join(lines).encode()) == expected,
        f"{package}: package differs from the evaluated payload",
    )
    return len(paths)


def constants(path):
    statements = ast.parse(read(path)).body
    return {
        stmt.targets[0].id: ast.literal_eval(stmt.value)
        for stmt in statements
        if isinstance(stmt, ast.Assign) and isinstance(stmt.targets[0], ast.Name)
    }


def verify_code(root, expected, capture, engine):
    frontend = root / "frontend"
    package = json.loads(read(frontend / "package.json"))
    lock = json.loads(read(frontend / "package-lock.json"))
    require(
        package["version"]
        == lock["version"]
        == lock["packages"][""]["version"]
        == expected["site_version"],
        "Site version differs from the npm lock",
    )
    backend = root / "backend/src/casandra_web"
    model = expected["model"]
    fields = constants(backend / "release_contract.py")
    require(
        fields["PROGRAM_VERSION"] == model["program_version"]
        and fields["BUNDLE_ID"] == model["bundle_id"]
        and fields["BUNDLE_MANIFEST_SHA256"] == model["bundle_manifest_sha256"]
        and fields["SPECIFICITY_MANIFEST_SHA256"] == expected["specificity_manifest_sha256"],
        "Backend release contract disagrees with the website",
    )
    # Pages serves static files. Match the reviewed public service responses,
    # independent of installer templates for other host configurations.
    recorded = frontend / "tests/public-api"
    verify_metadata(
        *(json.loads(read(recorded / (name + ".json"))) for name in ("health", "version", "config")),
        expected,
    )
    read(
        root / "backend/pyproject.toml",
        "c762ae6af4f7e71e57611afd5454659477347634cdef0da3d50b15669ddfbf1f",
    )
    version = expected["backend_version"]
    require(
        constants(backend / "__init__.py")["__version__"] == version
        and f'version = "{version}"' in read(root / "backend/pyproject.toml").decode().splitlines(),
        "Backend package version mismatch",
    )
    sources = {p.relative_to(root).as_posix(): sha(read(p)) for p in backend.glob("*.py")}
    require(
        sources == capture["backend_source_sha256"],
        "Backend Python files differ from the captured service",
    )
    count = check_payload(backend.parent, "casandra_web", 16, expected["backend_files_sha256"])
    if engine is not None:
        read(
            engine / "pyproject.toml",
            "6cfb36a4a8858c1d7fecf8d85bde9bcd287d4db02aa76003d2d2aee64a92d5a0",
        )
        count += check_payload(engine / "src", "casandra", 50, expected["engine_files_sha256"])
    return count


def verify_zip(files):
    bundle = "casandra-results.zip"
    others = [data for key, data in files.items() if key != bundle]
    with zipfile.ZipFile(io.BytesIO(files[bundle])) as archive:
        members = archive.infolist()
        names = {p.filename for p in members}
        require(
            len(names) == len(members) == len(others)
            and sum(p.file_size for p in members) == sum(map(len, others))
            and all(
                not PurePosixPath(n).is_absolute()
                and ".." not in PurePosixPath(n).parts
                and "\\" not in n
                for n in names
            ),
            "Incorrect example ZIP inventory",
        )
        require(
            Counter(sha(archive.read(p)) for p in members) == Counter(map(sha, others)),
            "ZIP contents differ from individual downloads",
        )
        if "gene-records.jsonl" in files:
            require(
                "casandra/protein_predictions.jsonl" in names
                and archive.read("casandra/protein_predictions.jsonl")
                == files["protein-predictions.jsonl"],
                "Genomic prediction path differs from the publication guide",
            )
    return len(others)


def verify_mode(folder, record, expected, names):
    mode = record["mode"]
    pin = expected["capture"]["modes"][mode]
    filename = "input.faa" if mode in PROTEIN else "input.fna"
    names.update((mode + "/job.json", mode + "/" + filename))
    job = json.loads(read(folder / "job.json", pin["job_sha256"]))
    read(folder / filename, pin["input_sha256"])
    summary = job["summary"]
    verify_provenance(summary, mode, expected)
    verify_detail(job["interactive_results"], mode, expected)
    require(
        job["status"] == "completed"
        and job["job_id"] == record["job_id"]
        and job["input"]["filename"] == filename
        and job["options"]["analysis_mode"] == mode
        and job["options"]["include_crispr_arrays"] is summary["include_crispr_arrays"] is False
        and summary["provenance"]["array_detection"]
        == {"requested": False, "status": "not_requested"}
        and summary["overview"] == record["overview"]
        and summary["specificity_decisions"] == record["specificity_decisions"]
        and record["input_sha256"] == pin["input_sha256"],
        f"{mode}: input, options, summary or capture mismatch",
    )
    files = {}
    for item in job["artifacts"]:
        name = item["name"]
        rel = mode + "/artifacts/" + name
        require(
            re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", name)
            and name not in files
            and item["bundled_path"] == "examples/" + rel
            and "download_url" not in item,
            f"{mode}: duplicate, private or unexpected artifact path",
        )
        names.add(rel)
        files[name] = read(folder / "artifacts" / name, item["sha256"])
        require(len(files[name]) == item["size_bytes"], f"{mode}: wrong size for {name}")
    require(len(files) == record["artifact_count"] == pin["artifact_count"], "Artifact count")
    run = json.loads(files["casandra-run.json"])
    manifest = json.loads(files["casandra-manifest.json"])
    model = expected["model"]
    require(
        job["input"]["sha256"] == run["inputs"][0]["sha256"]
        and manifest["schema_version"] == run["schema_version"] == result_schema(mode, expected)
        and all(run[k] == model[k] for k in ("bundle_id", "bundle_role", "program_version"))
        # Genome runs keep the model digest in the separate manifest.
        and (
            (mode not in PROTEIN and "bundle_manifest_sha256" not in run)
            or run.get("bundle_manifest_sha256") == model["bundle_manifest_sha256"]
        )
        and manifest["bundle_manifest_sha256"] == model["bundle_manifest_sha256"]
        and json.loads(files["casandra-results.json"]) == job["interactive_results"]
        and json.loads(files["result-summary.json"])
        == job["interactive_results"]["summary"]
        == summary,
        f"{mode}: inconsistent run, manifest or downloaded results",
    )
    counts = summary["overview"]
    total = sum(
        counts[k]
        for k in ("cas_protein_count", "abstained_protein_count", "baseline_negative_protein_count")
    )
    require(
        total
        == counts["protein_count" if mode in PROTEIN else "gene_count"]
        == len(files["protein-predictions.jsonl"].splitlines()),
        f"{mode}: outcome counts do not cover the protein records",
    )
    return {
        "artifacts": len(files),
        "members": verify_zip(files),
        "records": total,
        "accepted": counts["cas_protein_count"],
        "withheld": counts["abstained_protein_count"],
    }


def verify_public(folder, expected):
    examples = folder / "examples"
    pin = expected["capture"]
    capture = json.loads(read(examples / "capture-manifest.json", pin["manifest_sha256"]))
    read(examples / "source-manifest.json", pin["source_manifest_sha256"])
    model = expected["model"]
    require(
        capture["web_release_id"] == pin["web_release_id"] != expected["production_release_id"]
        and capture["bundle_id"] == model["bundle_id"]
        and capture["bundle_manifest_sha256"] == model["bundle_manifest_sha256"]
        and capture["runtime_version"] == model["program_version"]
        and capture["array_detection_tested"] is False
        and sorted(row["mode"] for row in capture["modes"]) == sorted(pin["modes"]),
        "Wrong saved release or capture inventory",
    )
    names = {"capture-manifest.json", "source-manifest.json"}
    modes = {
        row["mode"]: verify_mode(examples / row["mode"], row, expected, names)
        for row in capture["modes"]
    }
    require(names == inventory(examples), "Unexpected or missing example files")
    require(
        inventory(folder) == {"examples/" + n for n in names} | {"ATTRIBUTION.txt", "og.png"},
        "Unexpected or missing public files",
    )
    return capture, modes, len(names)


def tree_digest(root, names):
    h = hashlib.sha256()
    for name in sorted(names):
        h.update(f"{sha(read(root / name))}  {name}\n".encode())
    return h.hexdigest()


def verify_build_record(folder, frontend, expected):
    # Pin the complete build produced and tested for this version. This
    # covers both source inventory and generated page, scripts and styles.
    record = json.loads(read(
        folder / "site-build.json",
        "1635a16faa0a70711032472fbecd781867d58945cd049126f4c8f040548ea190",
    ))
    sources = {"index.html", "release.json", "package.json", "package-lock.json", "vite.config.js"}
    for subdirectory in ("src", "public"):
        sources.update(subdirectory + "/" + n for n in inventory(frontend / subdirectory))
    require(
        record.get("site_version") == expected["site_version"]
        and record.get("source_sha256") == tree_digest(frontend, sources),
        "Built website predates or differs from its sources. Rebuild before release",
    )
    require(
        record.get("output_sha256") == tree_digest(folder, inventory(folder) - {"site-build.json"}),
        "Built website files have changed since compilation",
    )


def verify_dist(folder, frontend, expected):
    verify_build_record(folder, frontend, expected)
    public = frontend / "public"
    files = inventory(folder)
    for name in inventory(public):
        read(folder / name, sha(read(public / name)))
        files.remove(name)
    read(folder / "release.json", PIN)
    html = unescape(read(folder / "index.html").decode())
    base = expected["base_path"]
    origin = expected["api_origin"]
    require(
        f'content="{expected["public_origin"]}{base}"' in html
        and f'content="{expected["site_version"]}"' in html
        and html.count("Content-Security-Policy") == 1
        and f"connect-src 'self' {origin};" in html,
        "Built site has wrong version, base path, target or content policy",
    )
    assets = set(
        re.findall(r'(?:src|href)="' + re.escape(base) + r'(assets/[\w.-]+\.(?:js|css))"', html)
    )
    scripts = b"".join(read(folder / a) for a in sorted(assets) if a.endswith(".js"))
    images = set(re.findall(re.escape(base) + r"(assets/[\w.-]+\.webp)", scripts.decode()))
    require(len(images) == 1, "Missing or unexpected site illustrations")
    read(folder / next(iter(images)), sha(read(frontend / "src/assets/casandra-portrait.webp")))
    require(
        files == assets | images | {"index.html", "release.json", "site-build.json"}
        and any(a.endswith(".css") for a in assets)
        and any(a.endswith(".js") for a in assets),
        "Built page has stale, missing or unexpected assets",
    )
    for value in (
        origin,
        base,
        expected["production_release_id"],
        expected["capture"]["manifest_sha256"],
    ):
        require(value.encode() in scripts, "Built client lacks required release identity")
    return len(files) + len(inventory(public))


def verify(root=ROOT, engine=None, api=None, dist=None):
    frontend = root / "frontend"
    expected = release(root)
    capture, modes, count = verify_public(frontend / "public", expected)
    payload = verify_code(root, expected, capture, engine)
    if api is not None:
        verify_metadata(
            *(json.loads(read(api / (name + ".json"))) for name in ("health", "version", "config")),
            expected,
        )
    site_files = verify_dist(dist, frontend, expected) if dist is not None else None
    return {
        "site": expected["site_version"],
        "backend": expected["backend_version"],
        "runtime": expected["model"]["program_version"],
        "payload_files": payload,
        "saved_examples": count,
        "modes": modes,
        "static_files": site_files,
        "captured_api_checked": api is not None,
        "network_used": False,
        "release_sha256": PIN,
        "network_deployment_checked": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--engine", type=Path, help="Paired standalone source tree, including models"
    )
    parser.add_argument(
        "--api", type=Path, help="Directory holding health, config and version JSON"
    )
    parser.add_argument("--dist", type=Path, help="Built publication site")
    args = parser.parse_args()
    try:
        report = verify(engine=args.engine, api=args.api, dist=args.dist)
    except (OSError, KeyError, TypeError, ValueError, RuntimeError, zipfile.BadZipFile) as issue:
        print(f"Publication check failed: {issue}", file=sys.stderr)
        return 1
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
