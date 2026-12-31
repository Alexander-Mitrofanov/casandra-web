<script setup>
import { computed, ref } from "vue";

import AppIcon from "../common/AppIcon.vue";

const props = defineProps({
  sequence: { type: String, required: true },
  filename: { type: String, required: true },
  inspection: { type: Object, required: true },
  issue: { type: String, default: "" },
  pending: { type: String, default: "" },
  fileSelected: Boolean,
  locked: Boolean,
  sequenceType: { type: String, default: "nucleotide" },
});
const emit = defineEmits(["edit", "files", "restore"]);
const dragging = ref(false);
const preview = computed(() => props.fileSelected && props.sequence.length > 2_000_000);
const describedBy = computed(() => [
  props.sequence && props.inspection.errors.length ? "sequence-validation-errors" : "",
  preview.value ? "sequence-preview" : "",
].filter(Boolean).join(" ") || undefined);
const protein = computed(() => props.sequenceType === "protein");
const inputName = computed(() => protein.value ? "Protein FASTA" : "Nucleotide FASTA");
const placeholder = computed(() => protein.value
  ? "Drop FASTA here, or paste protein sequences.\n\n>protein_1\nMSTNPKPQRKTK..."
  : "Drop FASTA here, or paste nucleotide sequences.\n\n>sequence_1\nATGCGTACGTTG...");
const acceptedFiles = computed(() => protein.value
  ? ".faa,.fa,.fasta,.fas,text/plain"
  : ".fna,.fa,.fasta,.fas,text/plain");

function choose(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  if (!props.locked) emit("files", files);
}

function drop(event) {
  dragging.value = false;
  if (!props.locked) emit("files", Array.from(event.dataTransfer?.files || []));
}
</script>

<template>
  <div class="fasta-input">
    <div class="fasta-field-heading">
      <label class="sequence-label" for="sequence-input">{{ inputName }}</label>
      <label class="file-button"><AppIcon name="upload" :size="17"/>Choose FASTA<input type="file" :disabled="locked" :accept="acceptedFiles" @change="choose"/></label>
    </div>
    <div :class="['sequence-editor', { dragging }]" @dragenter.prevent="dragging = true" @dragover.prevent @dragleave.prevent="dragging = false" @drop.prevent="drop">
      <textarea id="sequence-input" :value="preview ? sequence.slice(0, 4000) : sequence"
        :readonly="preview" :disabled="locked" spellcheck="false" rows="10"
        :aria-invalid="Boolean(sequence && inspection.errors.length)" :aria-describedby="describedBy"
        :placeholder="placeholder" @input="!locked && !preview && $emit('edit', $event.target.value)"/>
    </div>
    <div v-if="preview" id="sequence-preview" class="input-origin">
      Read-only preview of the first 4,000 characters. Input checks and submission use the full file.
      <button type="button" :disabled="locked" class="restore-draft" @click="$emit('edit', '')">Clear file</button>
    </div>
    <p v-if="pending" class="input-origin" role="status">{{ pending === 'file' ? 'Reading selected file…' : 'Loading example…' }}</p>
    <div v-else-if="issue" class="field-error" role="alert">
      {{ issue }} {{ sequence ? 'The previous input is still shown.' : 'Choose a new file or paste text.' }}
      <button v-if="sequence" type="button" class="restore-draft" @click="$emit('restore')">Use previous input</button>
    </div>
    <p v-else-if="fileSelected" class="input-origin" role="status">Selected file <strong>{{ filename }}</strong></p>
    <ul v-if="sequence && inspection.errors.length" id="sequence-validation-errors" class="validation-errors" aria-label="FASTA validation errors"><li v-for="error in inspection.errors.slice(0, 5)" :key="error">{{ error }}</li></ul>
  </div>
</template>
