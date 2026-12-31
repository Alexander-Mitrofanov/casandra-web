import { matchesFeatureRelease, matchesSummaryRelease, release } from "./release.js";
import { withDeadline } from "./utils/deadline.js";
import { verifyBytes } from "./utils/integrity.js";

const MODES = Object.freeze({
  complete_genome: { filename: "input.fna", sourceName: "input.fna", includeCrisprArrays: false },
  annotate_cas_genes: { filename: "input.faa", sourceName: "input.faa", includeCrisprArrays: false },
  classify_cassette: { filename: "input.faa", sourceName: "input.faa", includeCrisprArrays: false },
  metagenomic: { filename: "input.fna", sourceName: "input.fna", includeCrisprArrays: false },
});

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isCrisprArtifact(artifact) {
  return [artifact?.name, artifact?.scope, artifact?.role]
    .some((value) => /crispr/i.test(String(value || "")));
}

function summaryMatchesArrayOption(summary, includeCrisprArrays, analysisMode) {
  if (
    !isObject(summary)
    || summary.analysis_mode !== analysisMode
    || summary.include_crispr_arrays !== includeCrisprArrays
    || !Array.isArray(summary.crispr_arrays)
  ) return false;

  const provenance = summary.provenance;
  const arrayDetection = provenance?.array_detection;
  if (
    !isObject(provenance)
    || !isObject(arrayDetection)
    || arrayDetection.requested !== includeCrisprArrays
    || arrayDetection.status !== (includeCrisprArrays ? "completed" : "not_requested")
  ) return false;

  if (analysisMode === "complete_genome") {
    if (provenance.array_overlay_role !== (includeCrisprArrays ? "independent_coordinate_overlay" : "not_requested")) return false;
    if (includeCrisprArrays) {
      if (!String(provenance.crispridentify_version || "").trim()) return false;
    } else if (provenance.crispridentify_version != null || provenance.crispridentify_version_attestation != null) {
      return false;
    }
  }

  if (includeCrisprArrays) return true;
  return (
    summary.crispr_arrays.length === 0
    && Number(summary.overview?.crispr_array_count || 0) === 0
    && summary.detail_truncated?.crispr_arrays !== true
    && (!Array.isArray(summary.cassettes) || summary.cassettes.every((row) => row?.nearest_array == null))
  );
}

function jobMatchesArrayOption(job, includeCrisprArrays, analysisMode) {
  const details = job?.interactive_results;
  if (
    !summaryMatchesArrayOption(job?.summary, includeCrisprArrays, analysisMode)
    || !isObject(details)
    || details.analysis_mode !== analysisMode
    || !Array.isArray(details.features)
    || !Array.isArray(details.sources)
    || !summaryMatchesArrayOption(details.summary, includeCrisprArrays, analysisMode)
    || !Array.isArray(job?.artifacts)
  ) return false;

  if (includeCrisprArrays) return true;
  return (
    !details.features.some((row) => row?.kind === "crispr_array" || row?.nearest_array != null)
    && Number(details.feature_counts?.crispr_array || 0) === 0
    && !job.artifacts.some(isCrisprArtifact)
  );
}

function assetPath(path, digest) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("No saved file checksum is available.");
  const base = String(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  return base + path + "?v=" + digest;
}

async function fetchAsset(url, digest, signal) {
  return withDeadline(async request => {
    const response = await fetch(url, {
      signal: request, cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error("The selected example could not be loaded (" + response.status + ").");
    const bytes = await response.arrayBuffer();
    await verifyBytes(bytes, digest, "The saved file checksum differs from this release. Reload the page before trying again.");
    return bytes;
  }, 60_000, "The saved file took too long to load. Try again.", signal);
}

export function exampleDefinition(analysisMode) {
  const definition = MODES[analysisMode];
  if (!Object.hasOwn(MODES, analysisMode) || !definition) throw new Error("The selected analysis mode has no example.");
  return {
    ...definition,
    analysisMode,
    inputPath: `examples/${analysisMode}/${definition.sourceName}`,
    jobPath: `examples/${analysisMode}/job.json`,
  };
}

export function inputAsset(mode) {
  return assetPath(exampleDefinition(mode).inputPath, release.capture.modes[mode].input_sha256);
}

export async function loadExampleBytes(analysisMode, { signal } = {}) {
  return fetchAsset(inputAsset(analysisMode), release.capture.modes[analysisMode].input_sha256, signal);
}

export async function loadExampleInput(analysisMode, { signal } = {}) {
  const definition = exampleDefinition(analysisMode);
  const bytes = await loadExampleBytes(analysisMode, { signal });
  return { ...definition, sequence: new TextDecoder().decode(bytes) };
}

export async function loadExampleJob(analysisMode, { signal } = {}) {
  const { jobPath } = exampleDefinition(analysisMode);
  const digest = release.capture.modes[analysisMode].job_sha256;
  const bytes = await fetchAsset(assetPath(jobPath, digest), digest, signal);
  return validateExampleJob(analysisMode, JSON.parse(new TextDecoder().decode(bytes)));
}

export function validateExampleJob(analysisMode, job) {
  const definition = exampleDefinition(analysisMode);
  if (
    job?.status !== "completed"
    || job?.options?.analysis_mode !== analysisMode
    || job?.options?.include_crispr_arrays !== definition.includeCrisprArrays
    || job?.input?.filename !== definition.sourceName
    || !jobMatchesArrayOption(job, definition.includeCrisprArrays, analysisMode)
  ) {
    throw new Error("The selected example result is inconsistent with its analysis mode.");
  }
  if (!matchesSummaryRelease(job.summary) || !matchesFeatureRelease(job.interactive_results)) {
    throw new Error("The saved result comes from a different release.");
  }
  if (job.artifacts.length !== release.capture.modes[analysisMode].artifact_count ||
      job.artifacts.some(a => a.bundled_path !== "examples/" + analysisMode + "/artifacts/" + a.name)) {
    throw new Error("The saved file list comes from a different release.");
  }
  return job;
}

export function bundledArtifactPath(value, digest) {
  const path = String(value || "");
  if (!/^examples\/(complete_genome|annotate_cas_genes|classify_cassette|metagenomic)\/artifacts\/[A-Za-z0-9._-]+$/.test(path)) {
    throw new Error("The bundled artifact path is invalid.");
  }
  if ([".", ".."].includes(path.split("/").pop())) throw new Error("The bundled artifact path is invalid.");
  return assetPath(path, digest);
}

export async function loadSavedArtifact(artifact, signal) {
  const url = bundledArtifactPath(artifact.bundled_path, artifact.sha256);
  const bytes = await fetchAsset(url, artifact.sha256, signal);
  return new Blob([bytes], { type: artifact.media_type || "application/octet-stream" });
}
