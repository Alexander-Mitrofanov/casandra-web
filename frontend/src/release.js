import expected from "../release.json";

export const release = Object.freeze(expected);

export function matchesRelease(version) {
  if (
    version?.service !== "CasAndra Web"
    || version.casandra_role !== "authoritative_cas_caller"
    || version.crispridentify_role !== "independent_array_overlay"
    || version.version !== release.backend_version
    || version.api_version !== release.api_version
    || version.web_release_id !== release.production_release_id
  ) return false;
  return Object.entries(release.model).every(([key, value]) => (
    version.casandra_model?.[key] === value && version["casandra_" + key] === value
  ));
}

export function matchesSummaryRelease(summary) {
  const mode = summary?.analysis_mode;
  if (!Object.hasOwn(release.capture.modes, mode)) return false;
  const source = summary?.provenance;
  const protein = ["annotate_cas_genes", "classify_cassette"].includes(mode);
  return summary.schema_version === release.api_version &&
    source?.casandra_program_version === release.model.program_version &&
    source.casandra_bundle_id === release.model.bundle_id &&
    source.casandra_manifest_sha256 === release.model.bundle_manifest_sha256 &&
    source.casandra_bundle_role === release.model.bundle_role &&
    source.casandra_schema_version === (protein ? release.protein_schema_version : release.model.schema_version);
}

export function matchesFeatureRelease(detail) {
  const identity = detail?.release_identity;
  return detail?.schema_version === release.interactive_schema_version &&
    matchesSummaryRelease(detail.summary) && detail.analysis_mode === detail.summary.analysis_mode &&
    identity?.runtime_version === release.model.program_version &&
    identity.bundle_id === release.model.bundle_id &&
    identity.bundle_manifest_sha256 === release.model.bundle_manifest_sha256 &&
    identity.specificity_manifest_sha256 === release.specificity_manifest_sha256;
}

// The evaluated API publishes two views of the same nucleotide limits.
// Allow operational changes while rejecting mixed responses from different releases.
function confirmedInputPolicies(config) {
  const valid = value => Number.isSafeInteger(value) && value > 0;
  if (config.casandra_is_authoritative !== true || config.array_overlay_changes_cas_calls !== false ||
      !["max_total_residues", "max_record_residues", "max_protein_records", "max_protein_request_bytes",
        "max_header_characters", "retention_seconds"].every(key => valid(config[key])) ||
      config.max_record_residues !== config.max_protein_residues) return false;
  return [false, true].every(arrays => {
    const policy = config.input_policies?.[arrays ? "with_crispr_arrays" : "cas_only"];
    const prefix = arrays ? "max_array_" : "max_cas_only_";
    return policy?.when?.include_crispr_arrays === arrays &&
      ["request_bytes", "total_bases", "record_bases", "records"].every(key => {
        const limit = policy["max_" + key];
        return valid(limit) && limit === config[prefix + key] && (arrays || limit === config["max_" + key]);
      });
  });
}

export function publicationIssue(version, health, config) {
  if (!version) return "The public release could not be verified.";
  if (version.web_release_id !== release.production_release_id) {
    return "The live web deployment differs from the release evaluated for this site.";
  }
  if (!matchesRelease(version) || health?.version !== release.backend_version ||
      config?.api_version !== release.api_version ||
      health.service !== version.service || config.service !== version.service) {
    return "The live software differs from the release evaluated for this site.";
  }
  if (health.worker !== "ok" || health.database !== "ok") {
    return "A required service is not ready.";
  }
  if (!confirmedInputPolicies(config)) {
    return "The service returned incomplete or conflicting input settings.";
  }
  const modes = config.analysis_modes;
  if (!Array.isArray(modes) || modes.length !== Object.keys(release.capture.modes).length ||
      !Object.keys(release.capture.modes).every(mode => modes.includes(mode))) {
    return "The service did not confirm support for all four analysis modes.";
  }
  return "";
}
