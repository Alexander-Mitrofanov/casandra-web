<script setup>
import { computed, onBeforeUnmount, ref, watch } from "vue";

import { api } from "../../api.js";
import { loadSavedArtifact } from "../../examples.js";
import { verifyArtifact } from "../../utils/integrity.js";
import { saveBlob } from "../../utils/download.js";
import { asArray, downloadName, readableBytes } from "../../utils/formatting.js";
import AppIcon from "../common/AppIcon.vue";

const emit = defineEmits(["access-failure"]);
const props = defineProps({
  job: { type: Object, required: true },
  credential: { type: Object, default: null },
  maxArtifactBytes: { type: Number, default: 0 },
});
const artifacts = computed(() => asArray(props.job?.artifacts).map((artifact) => {
  const name = String(artifact?.name || "");
  const suffix = name.split(".").pop()?.toLowerCase();
  const format = artifact?.format || ({ faa: "fasta", fna: "fasta", fasta: "fasta", json: "json", jsonl: "ndjson", csv: "csv", zip: "zip", tsv: "tsv", gff3: "gff3" }[suffix] || "other");
  const preferredNames = new Set([
    "casandra-results.json", "casandra-results.csv", "all-proteins.faa",
    "cassette-proteins.faa", "cassette-cas-proteins.faa", "cas-proteins.faa",
    "cas-coding-sequences.fna", "crispr-arrays.fna", "crispr-components.fna",
  ]);
  return {
    ...artifact,
    format,
    role: artifact?.role || (preferredNames.has(name) ? (format === "fasta" ? "sequences" : "results") : name === "casandra-results.zip" ? "bundle" : "technical"),
  };
}));
const preferred = computed(() => {
  const order = { json: 0, csv: 1, fasta: 2 };
  return artifacts.value
    .filter((artifact) => ["results", "sequences"].includes(artifact.role) && ["fasta", "csv", "json"].includes(artifact.format))
    .sort((left, right) => (order[left.format] ?? 9) - (order[right.format] ?? 9) || String(left.name).localeCompare(String(right.name)));
});
const bundles = computed(() => artifacts.value.filter(artifact => artifact.role === "bundle"));
const rawArtifacts = computed(() => artifacts.value
  .filter(artifact => !preferred.value.includes(artifact) && !bundles.value.includes(artifact))
  .sort((a, b) => String(a.name).localeCompare(String(b.name))));
const availableFormats = computed(() => ["json", "csv", "fasta"]
  .filter((format) => preferred.value.some((artifact) => artifact.format === format)));
const downloading = ref("");
const error = ref("");
let active;
function reset() {
  active?.abort();
  active = undefined;
  downloading.value = "";
  error.value = "";
}
watch(() => [props.job.job_id, props.credential?.accessToken], reset, { flush: "sync" });
onBeforeUnmount(reset);

const scopeLabels = Object.freeze({
  all_features: "All reported features",
  all_proteins: "All submitted proteins",
  ordered_cassette_proteins: "All cassette proteins",
  cassette_cas_proteins: "Cas proteins in the cassette",
  cas_proteins: "Detected Cas proteins",
  cas_coding_sequences: "Cas coding sequences",
  crispr_arrays: "CRISPR array intervals",
  crispr_repeats_and_spacers: "CRISPR repeats and spacers",
});

function datasetLabel(artifact) {
  return scopeLabels[artifact?.scope] || String(artifact?.name || artifact?.artifact_id || "Result artifact");
}

function formatLabel(format) {
  return format === "fasta" ? "FASTA" : String(format || "file").toUpperCase();
}

async function download(artifact) {
  if (active) return;
  const id = String(artifact.artifact_id || artifact.name || "");
  if (!id) return;
  const request = new AbortController();
  active = request;
  downloading.value = id;
  error.value = "";
  try {
    let blob;
    if (artifact.bundled_path && !props.credential) {
      blob = await loadSavedArtifact(artifact, request.signal);
    } else {
      const current = props.credential;
      if (!current || (props.job.job_id && current.jobId !== props.job.job_id)) {
        throw new Error("Open this job with its private analysis link to download files.");
      }
      if (props.maxArtifactBytes && artifact.size_bytes > props.maxArtifactBytes) {
        throw new Error("This artifact exceeds the browser download limit.");
      }
      blob = await api.downloadArtifact(current.jobId, id, current.accessToken, { signal: request.signal });
      if (props.maxArtifactBytes && blob.size > props.maxArtifactBytes) {
        throw new Error("This artifact exceeds the browser download limit.");
      }
      await verifyArtifact(blob, artifact);
    }
    if (active === request) saveBlob(blob, downloadName(artifact.name, `${id}.dat`));
  } catch (issue) {
    if (active === request) {
      error.value = issue.message || "Artifact download failed.";
      if (props.credential && [401, 403, 410].includes(issue.status)) {
        emit("access-failure", { credential: props.credential, status: issue.status });
      }
    }
  } finally {
    if (active === request) {
      active = undefined;
      downloading.value = "";
    }
  }
}
</script>

<template>
  <section id="result-downloads" class="result-section downloads" aria-labelledby="downloads-heading"><div class="result-heading"><div><h3 id="downloads-heading">Download results</h3></div><p>Save reported features as JSON or CSV, or download sequences as FASTA.</p></div>
    <div v-if="bundles.length" class="bundle-downloads">
      <div class="artifact-list">
        <button v-for="artifact in bundles" :key="artifact.artifact_id" type="button" :disabled="Boolean(downloading)" @click="download(artifact)">
          <span><strong>{{ artifact.name }}</strong> <small>ZIP · {{ readableBytes(artifact.size_bytes) }}</small></span> <span class="download-action"><AppIcon name="download" :size="17"/>{{ downloading === artifact.artifact_id ? 'Preparing…' : 'Download' }}</span>
        </button>
      </div>
      <p>Get all files in one ZIP. Some browsers limit multiple downloads in quick succession.</p>
    </div>
    <p v-if="['complete_genome','metagenomic'].includes(job.summary?.analysis_mode) && artifacts.some(file => file.name === 'protein-predictions.jsonl')" class="artifact-note translation-note">
      The feature JSON and CSV omit individual initial negatives. For every translated protein, download <code>protein-predictions.jsonl</code> under Raw evidence files or open <code>casandra/protein_predictions.jsonl</code> inside the ZIP.
    </p>
    <p v-if="!preferred.length" class="artifact-note"><AppIcon name="info" :size="17"/>The service did not list a FASTA, CSV, or JSON result file for this completed job.</p>
    <template v-else>
      <div class="preferred-downloads">
        <p class="download-format-note"><strong v-for="format in availableFormats" :key="format">{{ formatLabel(format) }}</strong><span>Feature and sequence files</span></p>
        <div class="artifact-list preferred-artifact-list"><button v-for="artifact in preferred" :key="artifact.artifact_id" type="button" :class="`artifact-${artifact.format}`" :disabled="Boolean(downloading)" @click="download(artifact)"><span class="artifact-icon"><AppIcon name="file"/><i>{{ formatLabel(artifact.format) }}</i></span> <span><strong>{{ datasetLabel(artifact) }}</strong> <small>{{ artifact.name }} · {{ readableBytes(artifact.size_bytes) }}</small></span> <span class="download-action"><AppIcon name="download" :size="17"/>{{ downloading === artifact.artifact_id ? 'Preparing…' : 'Download' }}</span></button></div>
      </div>
    </template>
    <details v-if="rawArtifacts.length" class="raw-evidence-downloads"><summary>Raw evidence files ({{ rawArtifacts.length }})</summary><p><template v-if="rawArtifacts.some(item => item.bundled_path)">Saved examples use portable file names and matching archive checksums. Predictions are unchanged. </template>The ZIP includes the runtime manifest, original model predictions, scores and any rejected cassette candidates. Raw scores do not estimate the probability of a correct call.</p><div class="artifact-list"><button v-for="artifact in rawArtifacts" :key="artifact.artifact_id || artifact.name" type="button" :disabled="Boolean(downloading)" @click="download(artifact)"><span><strong>{{ datasetLabel(artifact) }}</strong> <small>{{ formatLabel(artifact.format) }} · {{ readableBytes(artifact.size_bytes) }}</small></span> <span class="download-action"><AppIcon name="download" :size="17"/>{{ downloading === artifact.artifact_id ? 'Preparing…' : 'Download' }}</span></button></div></details>
    <p v-if="credential && maxArtifactBytes" class="download-memory-note">This browser buffers each artifact before saving. The configured cap is {{ readableBytes(maxArtifactBytes) }}.</p><p v-if="error" class="download-error" role="alert">{{ error }}</p>
  </section>
</template>
