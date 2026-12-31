import { onBeforeUnmount, onMounted, ref } from "vue";

import { api } from "../api.js";
import { publicationIssue } from "../release.js";

export const HEALTH_TIMEOUT_MS = 15_000;

// Local size feedback before the first reply. A matching live configuration
// still has to enable submissions. releaseGate.test.js checks these fallbacks.
const DEFAULT_LIMITS = Object.freeze({
  maxBases: 100_000_000,
  maxRecordBases: 100_000_000,
  maxRecords: 10_000,
  maxResidues: 2_000_000,
  maxRecordResidues: 100_000,
  maxProteinRecords: 10_000,
  maxRequestBytes: 4_500_000,
  maxCasOnlyRequestBytes: 110_000_000,
  maxCasOnlyBases: 100_000_000,
  maxCasOnlyRecords: 10_000,
  maxCasOnlyRecordBases: 100_000_000,
  maxArrayRequestBytes: 4_500_000,
  maxArrayBases: 2_000_000,
  maxArrayRecords: 20,
  maxArrayRecordBases: 2_000_000,
  maxArtifactBytes: 0,
  maxHeaderCharacters: 200,
});

export function useServiceConfig(client = api) {
  const service = ref({ state: "checking", message: "Checking analysis service" });
  const limits = ref({ ...DEFAULT_LIMITS });
  let controller;

  async function refresh() {
    controller?.abort();
    const probe = new AbortController();
    controller = probe;
    service.value = { state: "checking", message: "Checking analysis service" };
    const startupDeadline = performance.now() + HEALTH_TIMEOUT_MS;
    let decided = false;
    let versionDone = false;
    let version;
    let config;
    const strict = client.publication === true;
    function expire() {
      if (controller !== probe || probe.signal.aborted) return;
      probe.abort();
      // A late optional version must never reverse a completed status check.
      if (!decided) service.value = { state: "offline", message: "No reply in 15 seconds. Check again or view a saved example." };
    }
    const timer = window.setTimeout(expire, HEALTH_TIMEOUT_MS);
    probe.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    function active() {
      if (performance.now() >= startupDeadline) expire();
      return controller === probe && !probe.signal.aborted;
    }
    function identity() {
      const nested = version?.casandra_model;
      const canonical = nested?.program_version;
      const alias = version?.casandra_program_version;
      const checksum = nested?.bundle_manifest_sha256;
      const other = version?.casandra_bundle_manifest_sha256;
      const text = (value) => typeof value === "string" && value.trim() ? value : undefined;
      const current = text(canonical) || text(alias);
      // A match requires a complete pair from one representation. An alias
      // cannot supply missing pieces or contradict the selected identity.
      const hash = text(canonical) && checksum !== undefined ? checksum : text(alias) ? other : undefined;
      const consistent = current && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)
        && [canonical, alias].every((v) => v === undefined || v === current)
        && [checksum, other].every((v) => v === undefined || v === hash);
      return {
        casandraVersion: current || text(config?.casandra_model?.program_version) || text(config?.casandra_program_version),
        manifest: consistent ? hash : undefined,
        releaseId: text(version?.web_release_id),
      };
    }
    async function readVersion() {
      try {
        version = await client.version?.({ signal: probe.signal, startupDeadline: strict ? startupDeadline : undefined });
      } catch {
        version = null;
      }
      versionDone = true;
      if (decided && active()) {
        service.value = { ...service.value, ...identity() };
        window.clearTimeout(timer);
      }
    }
    // The publication endpoint must match the reviewed pair. A generic
    // installation can still expose its limits without version metadata.
    const versionRead = readVersion();
    try {
      const options = { signal: probe.signal, startupDeadline };
      const [health, settings] = await Promise.all([
        client.health(options), client.config(options), strict ? versionRead : undefined,
      ]);
      if (!active()) return;
      config = settings;
      const usable = config && typeof config === "object" && !Array.isArray(config)
        && Object.keys(config).length > 0;
      const supportsAdmission = config?.supports_admission_check === true;
      const releaseIssue = strict ? publicationIssue(version, health, settings) : "";
      let state = health?.status === "ok" && usable && !releaseIssue ? "online" : "degraded";
      if (state === "online" && supportsAdmission) {
        const response = await client.admission({ signal: probe.signal }).catch(() => null);
        if (!active()) return;
        state = response?.status === "available" ? "online" : response?.status === "busy" ? "busy" : "degraded";
      }
      service.value = {
        state,
        releaseIssue,
        supportsAdmission,
        message: state === "online" ? "Analysis service online" : state === "busy" ? "Capacity reached" : "Analysis service degraded",
        apiVersion: config?.api_version,
        retentionSeconds: config?.retention_seconds,
        ...identity(),
        crispridentifyVersion: config?.crispridentify_version,
      };
      const casOnly = config?.input_policies?.cas_only;
      const withArrays = config?.input_policies?.with_crispr_arrays;
      const genericBases = config?.max_total_bases || config?.max_sequence_bases || DEFAULT_LIMITS.maxBases;
      limits.value = {
        maxBases: genericBases,
        maxRecordBases: config?.max_record_bases || DEFAULT_LIMITS.maxRecordBases,
        maxRecords: config?.max_records || DEFAULT_LIMITS.maxRecords,
        maxResidues: config?.max_total_residues || config?.max_sequence_residues || genericBases,
        maxRecordResidues: config?.max_record_residues || config?.max_protein_residues || config?.max_record_bases || DEFAULT_LIMITS.maxRecordResidues,
        maxProteinRecords: config?.max_protein_records || config?.max_records || DEFAULT_LIMITS.maxProteinRecords,
        maxRequestBytes: config?.max_protein_request_bytes || config?.max_request_bytes || DEFAULT_LIMITS.maxRequestBytes,
        maxCasOnlyRequestBytes: casOnly?.max_request_bytes || config?.max_cas_only_request_bytes || config?.max_request_bytes || DEFAULT_LIMITS.maxCasOnlyRequestBytes,
        maxCasOnlyBases: casOnly?.max_total_bases || config?.max_cas_only_total_bases || genericBases,
        maxCasOnlyRecords: casOnly?.max_records || config?.max_cas_only_records || config?.max_records || DEFAULT_LIMITS.maxCasOnlyRecords,
        maxCasOnlyRecordBases: casOnly?.max_record_bases || config?.max_cas_only_record_bases || config?.max_record_bases || DEFAULT_LIMITS.maxCasOnlyRecordBases,
        maxArrayRequestBytes: withArrays?.max_request_bytes || config?.max_array_request_bytes
          || Math.min(DEFAULT_LIMITS.maxArrayRequestBytes, config?.max_request_bytes || DEFAULT_LIMITS.maxRequestBytes),
        maxArrayBases: withArrays?.max_total_bases || config?.max_array_total_bases
          || Math.min(DEFAULT_LIMITS.maxArrayBases, genericBases),
        maxArrayRecords: withArrays?.max_records || config?.max_array_records
          || Math.min(DEFAULT_LIMITS.maxArrayRecords, config?.max_records || DEFAULT_LIMITS.maxRecords),
        maxArrayRecordBases: withArrays?.max_record_bases || config?.max_array_record_bases || config?.max_record_bases || DEFAULT_LIMITS.maxArrayRecordBases,
        maxArtifactBytes: config?.max_artifact_bytes || config?.max_archive_bytes || 0,
        maxHeaderCharacters: config?.max_header_characters || DEFAULT_LIMITS.maxHeaderCharacters,
      };
      decided = true;
      if (versionDone) window.clearTimeout(timer);
    } catch (error) {
      if (active()) {
        probe.abort();
        service.value = {
          state: "offline",
          message: error?.message || "The analysis API could not be reached.",
        };
      }
    }
  }

  onMounted(refresh);
  onBeforeUnmount(() => {
    controller?.abort();
    controller = undefined;
  });
  return { service, limits, refresh };
}
