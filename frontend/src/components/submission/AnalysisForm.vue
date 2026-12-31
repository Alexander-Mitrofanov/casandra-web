<script setup>
import { computed, onBeforeUnmount, ref, watch } from "vue";

import { ApiError, api } from "../../api.js";
import { loadExampleJob } from "../../examples.js";
import { useInputDraft } from "../../composables/useInputDraft.js";
import { matchesRelease } from "../../release.js";
import { withDeadline } from "../../utils/deadline.js";
import { inspectFasta } from "../../fasta.js";
import { normalizeJobCredential } from "../../jobStore.js";
import { analysisModeDefinition, isProteinAnalysis } from "../../science.js";
import { buildSubmission, submissionBytes } from "../../submission.js";
import AppIcon from "../common/AppIcon.vue";
import InfoTooltip from "../common/InfoTooltip.vue";
import FastaInput from "./FastaInput.vue";
import GeneModeSelector from "./GeneModeSelector.vue";
import InputSummary from "./InputSummary.vue";

const props = defineProps({
  service: { type: Object, required: true },
  limits: { type: Object, required: true },
  hasActiveJob: Boolean,
});
const emit = defineEmits(["posting", "recheck", "submitted", "example-completed", "example-cleared"]);

const analysisMode = ref("complete_genome");
const includeCrisprArrays = ref(false);
const submitting = ref(false);
const posting = ref(false);
const error = ref("");
const showingExample = ref(false);
let submittingLatch = false;
let pendingProbe;
onBeforeUnmount(() => pendingProbe?.abort());

async function confirmService() {
  const request = new AbortController();
  pendingProbe = request;
  try {
    if (api.publication) {
      const current = await withDeadline(signal => api.version({ signal }), 15_000,
        "Release check timed out.", request.signal).catch(() => null);
      if (!matchesRelease(current) || request.signal.aborted) {
        emit("recheck");
        throw new ApiError("The reviewed service version could not be confirmed. No sequence was sent. Check the service and try again.");
      }
    }
    if (!props.service.supportsAdmission) return;
    const reply = await withDeadline(signal => api.admission({ signal }), 8_000,
      "Capacity check timed out.", request.signal).catch(() => null);
    if (reply?.status === "available" && !request.signal.aborted) return;
    emit("recheck");
    const detail = reply?.status === "busy" ? "The service has reached capacity." : "Availability could not be verified.";
    throw new ApiError(detail + " No sequence was sent. Check again later.");
  } finally {
    pendingProbe = undefined;
  }
}

const mode = computed(() => analysisModeDefinition(analysisMode.value));
const proteinInput = computed(() => isProteinAnalysis(analysisMode.value));
const inspection = computed(() => inspectFasta(draft.value.sequence, {
  maxHeaderCharacters: props.limits.maxHeaderCharacters,
  sequenceType: mode.value.sequenceType,
  keepSequence: false,
  recordLimit: Math.max(10_000, inputLimits.value.maxRecords || 0),
}));
const payload = computed(() => buildSubmission({
  sequence: draft.value.sequence,
  filename: draft.value.filename,
  analysisMode: analysisMode.value,
  includeCrisprArrays: includeCrisprArrays.value,
}));
const requestBytes = computed(() => submissionBytes(payload.value));
const inputLimits = computed(() => {
  if (proteinInput.value) return {
    ...props.limits,
    maxRecords: props.limits.maxProteinRecords || props.limits.maxRecords,
    maxBases: props.limits.maxResidues || props.limits.maxBases,
    maxRecordBases: props.limits.maxRecordResidues || props.limits.maxRecordBases,
  };
  if (analysisMode.value === "complete_genome" && includeCrisprArrays.value) return {
    ...props.limits,
    maxRecords: props.limits.maxArrayRecords || props.limits.maxRecords,
    maxBases: props.limits.maxArrayBases || props.limits.maxBases,
    maxRecordBases: props.limits.maxArrayRecordBases || props.limits.maxRecordBases,
    maxRequestBytes: props.limits.maxArrayRequestBytes || props.limits.maxRequestBytes,
  };
  return {
    ...props.limits,
    maxRecords: props.limits.maxCasOnlyRecords || props.limits.maxRecords,
    maxBases: props.limits.maxCasOnlyBases || props.limits.maxBases,
    maxRecordBases: props.limits.maxCasOnlyRecordBases || props.limits.maxRecordBases,
    maxRequestBytes: props.limits.maxCasOnlyRequestBytes || props.limits.maxRequestBytes,
  };
});
const withinLimits = computed(() => (
  (!inputLimits.value.maxRecords || inspection.value.recordCount <= inputLimits.value.maxRecords)
  && (!inputLimits.value.maxBases || inspection.value.baseCount <= inputLimits.value.maxBases)
  && (!inputLimits.value.maxRecordBases || inspection.value.records.every((row) => row.symbolCount <= inputLimits.value.maxRecordBases))
  && (!inputLimits.value.maxRequestBytes || requestBytes.value <= inputLimits.value.maxRequestBytes)
));
function inputChanged() {
  error.value = "";
  if (showingExample.value) {
    showingExample.value = false;
    emit("example-cleared");
  }
}

const { draft, pending, blocked, edit, restore, loadFiles, loadExample, revision } =
  useInputDraft(analysisMode, inputLimits, inputChanged);
const matchesLoadedExample = computed(() => draft.value.origin === "example" && !includeCrisprArrays.value);
const canOpen = computed(() => !blocked.value && !props.hasActiveJob && matchesLoadedExample.value);
const canUpload = computed(() => (
  !blocked.value && !props.hasActiveJob && props.service.state === "online"
  && inspection.value.valid && withinLimits.value
));
const ready = computed(() => matchesLoadedExample.value ? canOpen.value : canUpload.value);
const inputCopy = computed(() => ({
  complete_genome: { title: "Provide complete genome sequences", note: "Raw nucleotide FASTA · one or more contigs" },
  annotate_cas_genes: { title: "Provide protein sequences", note: "Protein FASTA · every record is analyzed separately" },
  classify_cassette: { title: "Provide the putative Cas cassette", note: "Protein FASTA · record order is preserved" },
  metagenomic: { title: "Provide metagenomic sequences", note: "Raw nucleotide FASTA · every contig is analyzed separately" },
})[analysisMode.value]);
const pipelineCopy = computed(() => {
  if (analysisMode.value === "annotate_cas_genes") return { title: "CasAndra protein annotation", detail: "Each protein → family call, withheld call or initial negative" };
  if (analysisMode.value === "classify_cassette") return { title: "CasAndra cassette classification", detail: "Ordered protein set → CRISPR type" };
  if (analysisMode.value === "metagenomic") return { title: "CasAndra metagenomic analysis", detail: "Every contig → independent Cas gene detection" };
  return includeCrisprArrays.value
    ? { title: "CasAndra + CRISPRidentify", detail: "Cas genes → cassette classification → CRISPR arrays" }
    : { title: "CasAndra complete-genome analysis", detail: "Cas gene detection → annotation → classification" };
});

watch(analysisMode, (next) => {
  if (next !== "complete_genome") includeCrisprArrays.value = false;
});
watch(includeCrisprArrays, inputChanged);

async function submitForConfirmation(input) {
  try {
    const response = await api.submit(input);
    const initialJob = response?.job;
    const credential = normalizeJobCredential({
      jobId: initialJob?.job_id,
      accessToken: response?.access_token,
      expiresAt: initialJob?.expires_at || null,
    });
    return { credential, initialJob };
  } catch (issue) {
    // A gateway can fail after forwarding the job. A rejection from the
    // application, such as a validation or storage error, is conclusive.
    if (issue instanceof ApiError && (
      (issue.status >= 400 && issue.status < 500 && issue.status !== 408)
      || (issue.status === 503 && issue.retrySeconds != null && issue.capacityRejection)
      || ["invalid_api_base", "insecure_api_base"].includes(issue.code)
    )) throw issue;
    throw new ApiError(
      "We could not confirm submission. The server may have received this job. "
      + "We did not retry. If you saved a job link, check it before submitting again. "
      + "Resubmitting can create a duplicate.",
    );
  }
}

async function submit(live = false) {
  if (submittingLatch || !(live ? canUpload.value : ready.value)) return;
  const expectedRevision = revision();
  submittingLatch = true;
  submitting.value = true;
  error.value = "";
  try {
    if (!live && matchesLoadedExample.value) {
      const completed = await loadExampleJob(analysisMode.value);
      if (revision() !== expectedRevision || !canOpen.value) return;
      showingExample.value = true;
      emit("example-completed", completed);
      return;
    }
    if (api.publication || props.service.supportsAdmission) {
      const expectedInput = payload.value;
      await confirmService();
      if (!canUpload.value || revision() !== expectedRevision || payload.value !== expectedInput) {
        throw new ApiError("The input or service changed. Review it before submitting again. No sequence was sent.");
      }
    }
    posting.value = true;
    emit("posting", true);
    const { credential, initialJob } = await submitForConfirmation(payload.value);
    emit("submitted", credential, initialJob);
  } catch (submitError) {
    const capacity = [429,503].includes(submitError.status);
    const wait = submitError.retrySeconds;
    error.value = submitError.message || "The analysis could not be submitted.";
    if (capacity) {
      error.value += wait ? ` Wait at least ${wait} seconds before trying again.` : " Please try again later.";
      error.value += " No automatic retry.";
      emit("recheck");
    }
  } finally {
    if (posting.value) {
      posting.value = false;
      emit("posting", false);
    }
    submittingLatch = false;
    submitting.value = false;
  }
}
</script>

<template>
  <section id="workflow" class="workflow" aria-label="CasAndra analysis">
    <form novalidate @submit.prevent="submit()">
      <GeneModeSelector :disabled="posting" v-model="analysisMode" v-model:include-crispr-arrays="includeCrisprArrays"/>
      <div class="input-section" role="group" aria-labelledby="input-section-title">
        <div class="form-section-title input-section-title">
          <span id="input-section-title"><b>2</b><span class="input-title-text">{{ inputCopy.title }}</span></span>
          <div class="input-section-actions">
            <button
              type="button"
              class="input-example-button"
              :disabled="hasActiveJob || pending === 'example' || submitting"
              :aria-label="`${pending === 'example' ? 'Loading example…' : 'Test example'} for ${mode.title}`"
              @click="loadExample"
            ><AppIcon name="dna" :size="17"/>{{ pending === 'example' ? 'Loading example…' : 'Test example' }}</button>
            <InfoTooltip tooltip-id="analysis-input-help" :label="`Input help for ${mode.title}`">
              <strong>{{ mode.title }} input and workflow</strong>
              <p>{{ mode.helpIntro }}</p>
              <ol><li v-for="step in mode.helpSteps" :key="step">{{ step }}</li></ol>
              <p><b>Input:</b> {{ inputCopy.note }}. Choose a plain-text {{ proteinInput ? '.faa, .fa, or .fasta' : '.fna, .fa, or .fasta' }} file, drag it into the upload area, or paste FASTA records.</p>
              <p><b>Analysis:</b> {{ pipelineCopy.title }}. {{ pipelineCopy.detail }}.</p>
              <p><b>Actions:</b> Test example loads public FASTA. View saved result opens a local capture with arrays off. Run on server submits that example again. Edits or a change to the array setting require a server run.</p>
              <p class="tooltip-note"><b>Sequence privacy:</b> Use non-sensitive research sequence only. Custom FASTA is sent to the service operator when analysis begins. A private analysis link grants access to its submitted job, so keep it private. Do not submit clinical, personal, controlled, or confidential sequence.</p>
            </InfoTooltip>
          </div>
        </div>
        <p class="input-instruction">{{ inputCopy.note }}.</p>
        <div class="input-layout">
          <FastaInput :locked="posting" :sequence="draft.sequence" :filename="draft.filename" :inspection="inspection"
            :pending="pending" :issue="draft.issue" :file-selected="draft.origin === 'file'"
            :sequence-type="mode.sequenceType" @edit="edit" @files="loadFiles" @restore="restore"/>
          <div class="input-sidebar">
            <InputSummary :blocked="blocked" :inspection="inspection" :limits="inputLimits" :request-bytes="requestBytes" :analysis-mode="analysisMode"/>
            <div class="input-submit-row">
              <button v-if="matchesLoadedExample && !hasActiveJob" type="button" class="fresh-run" :disabled="!canUpload || submitting" @click="submit(true)">Run on server</button>
              <button class="primary-button" type="submit" :disabled="!ready || submitting"><span>{{ submitting ? 'Running…' : hasActiveJob ? 'Current job still open' : matchesLoadedExample ? 'View saved result' : service.state !== 'online' ? 'Service unavailable' : 'Run analysis' }}</span><AppIcon name="arrow"/></button>
            </div>
            <div v-if="error" class="submit-error" role="alert"><AppIcon name="warning"/><span>{{ error }}</span></div>
            <div v-if="hasActiveJob" class="active-job-lock" role="status"><AppIcon name="info"/><span><strong>An analysis is already open.</strong> Save its private link and leave the analysis before starting another. Leaving a running job does not cancel it.</span></div>
            <p class="submission-policy">
              <template v-if="matchesLoadedExample">The saved result opens without an upload. <template v-if="!withinLimits || !inspection.valid">The current upload limits apply only to a new run.</template><template v-else>Run on server submits this public example again.</template></template>
              <template v-else>Use non-sensitive research sequences only. Run analysis sends this FASTA and its headers to the service.</template>
              <a href="?guide=1#access" target="_blank" rel="noopener noreferrer">Data handling and terms</a>
            </p>
          </div>
        </div>
      </div>
    </form>
  </section>
</template>
