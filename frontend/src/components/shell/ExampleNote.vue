<script setup>
import { computed } from "vue";
import ExampleDownload from "./ExampleDownload.vue";

const props = defineProps({
  job: { type: Object, required: true },
  service: { type: Object, required: true },
});
const source = computed(() => props.job.summary.provenance);
const identity = computed(() => {
  const { casandraVersion, manifest } = props.service;
  if (!casandraVersion || !manifest) return "unknown";
  return casandraVersion === source.value.casandra_program_version &&
    manifest === source.value.casandra_manifest_sha256 ? "matched" : "different";
});
</script>

<template>
  <aside class="snapshot-note" aria-label="Saved example provenance">
    <div role="status">
      <strong>Saved example · CasAndra {{ source.casandra_program_version }}</strong>
      <p>Previously computed with arrays off. No job was submitted.</p>
      <p v-if="service.releaseIssue" class="drift">{{ service.releaseIssue }} New uploads are paused.</p>
      <p v-else-if="identity === 'matched'">The live program version and model checksum match this example.</p>
      <p v-else-if="identity === 'different'" class="drift">The live software or model differs. A new run may give different results.</p>
      <p v-else>The live version or model checksum could not be verified.</p>
    </div>
    <div class="snapshot-links">
      <ExampleDownload :mode="job.options.analysis_mode">Download input FASTA</ExampleDownload>
      <a href="?guide=1" target="_blank" rel="noopener noreferrer">Read the guide</a>
    </div>
  </aside>
</template>
