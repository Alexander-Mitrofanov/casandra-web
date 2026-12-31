<script setup>
import { onBeforeUnmount, ref, watch } from "vue";
import { exampleDefinition, loadExampleBytes } from "../../examples.js";
import { saveBlob } from "../../utils/download.js";

const props = defineProps({ mode: { type: String, required: true }, label: String });
const error = ref("");
const busy = ref(false);
let request;

function reset() {
  request?.abort();
  busy.value = false;
  error.value = "";
}

watch(() => props.mode, reset);
onBeforeUnmount(reset);

async function download() {
  if (busy.value) return;
  const controller = new AbortController();
  request = controller;
  error.value = "";
  busy.value = true;
  try {
    const bytes = await loadExampleBytes(props.mode, { signal: controller.signal });
    if (!controller.signal.aborted) {
      saveBlob(new Blob([bytes], { type: "text/x-fasta" }), exampleDefinition(props.mode).filename);
    }
  } catch (issue) {
    if (!controller.signal.aborted) error.value = issue.message || "The example could not be downloaded.";
  } finally {
    if (request === controller) busy.value = false;
  }
}
</script>

<template>
  <span class="example-file">
    <button class="example-download" type="button" :disabled="busy" :aria-label="label" @click="download">
      <slot />{{ busy ? "…" : "" }}
    </button>
    <span v-if="error" role="alert">{{ error }}</span>
  </span>
</template>
