<script setup>
import { computed, ref } from "vue";

import { TERMINAL_STATUSES, phaseIndex, phasesForAnalysis } from "../../science.js";
import AppIcon from "../common/AppIcon.vue";
import RecoveryCredential from "./RecoveryCredential.vue";

const props = defineProps({
  job: { type: Object, required: true },
  credential: { type: Object, required: true },
  cancelling: Boolean,
});
defineEmits(["cancel", "forget"]);
const leaving = ref(false);

const expiry = computed(() => {
  const ms = Date.parse(props.job?.expires_at);
  return Number.isFinite(ms) ? new Date(ms).toUTCString() : "";
});
const terminal = computed(() => TERMINAL_STATUSES.has(props.job?.status));
const successful = computed(() => props.job?.status === "completed");
const explicitAnalysisMode = computed(() => props.job?.options?.analysis_mode || props.job?.summary?.analysis_mode || "");
const analysisMode = computed(() => explicitAnalysisMode.value || "complete_genome");
const includeCrisprArrays = computed(() => {
  if (Object.hasOwn(props.job?.options || {}, "include_crispr_arrays")) return Boolean(props.job.options.include_crispr_arrays);
  if (Object.hasOwn(props.job?.summary || {}, "include_crispr_arrays")) return Boolean(props.job.summary.include_crispr_arrays);
  return !explicitAnalysisMode.value;
});
const progressPhases = computed(() => phasesForAnalysis(analysisMode.value, includeCrisprArrays.value).slice(0, -1));
const currentIndex = computed(() => {
  const current = props.job?.phase || (props.job?.status === "completed" ? "completed" : "queued");
  const exact = progressPhases.value.findIndex((phase) => phase.id === current);
  if (exact >= 0) return exact;
  const currentRank = phaseIndex(current);
  return progressPhases.value.reduce((index, phase, candidate) => phaseIndex(phase.id) <= currentRank ? candidate : index, 0);
});
const statusTitle = computed(() => ({
  queued: "Analysis queued",
  running: "Analysis running",
  completed: "Analysis complete",
  failed: "Analysis failed",
  cancelled: "Analysis cancelled",
})[props.job?.status] || "Waiting for job status");
</script>

<template>
  <section :class="['job-panel', `job-${job?.status || 'queued'}`]" aria-labelledby="job-heading">
    <div class="job-heading"><div><p class="eyebrow">Your analysis</p><h2 id="job-heading" tabindex="-1">{{ statusTitle }}</h2></div><span :class="['job-badge', successful ? 'success' : terminal ? 'terminal' : 'active']" role="status"><i/>{{ successful ? 'Results ready' : terminal ? statusTitle : job?.queue_position ? `Queue ${job.queue_position}` : job?.status ? 'In progress' : 'Checking status' }}</span></div>
    <RecoveryCredential :credential="credential"/>
    <ol v-if="!terminal && job?.status" class="stage-list" aria-label="Analysis progress"><li v-for="(phase, index) in progressPhases" :key="phase.id" :class="index < currentIndex ? 'complete' : index === currentIndex ? 'current' : 'pending'" :aria-current="index === currentIndex ? 'step' : undefined"><span><AppIcon v-if="index < currentIndex" name="check" :size="15"/><template v-else>{{ index + 1 }}</template></span><div><strong>{{ phase.label }}</strong><small>{{ phase.detail }}</small></div></li></ol>
    <div v-if="!terminal" class="queue-row">
      <span>{{ job?.cancel_requested ? 'Cancellation requested. Waiting for confirmation.' : 'Save your private link before leaving. Leaving does not cancel the job.' }}</span>
      <button v-if="job?.status" class="cancel-button" type="button" :disabled="cancelling || job?.cancel_requested" @click="$emit('cancel')">
        <AppIcon name="stop" :size="16"/>{{ cancelling ? 'Cancelling…' : job?.cancel_requested ? 'Cancellation requested' : 'Cancel job' }}
      </button>
      <button class="leave-job-button" type="button" :aria-expanded="leaving" @click="leaving = !leaving">{{ leaving ? 'Stay on this job' : 'Leave analysis' }}</button>
    </div>
    <div v-if="leaving && !terminal" class="queue-row">
      <span>You will need the private link to return to this analysis.</span>
      <button class="leave-job-button" type="button" @click="$emit('forget')">Clear this tab and leave</button>
    </div>
    <div v-if="job?.status === 'failed'" class="job-message error" role="alert"><AppIcon name="warning"/><div><strong>The workflow did not complete</strong><p>{{ job.error?.message || job.error || 'The service reported an analysis failure.' }}</p></div></div>
    <div v-if="job?.status === 'cancelled'" class="job-message"><AppIcon name="info"/><div><strong>Job cancelled</strong><p>Partial working files are not presented as scientific results.</p></div></div>
    <div v-if="terminal" class="queue-row"><span><template v-if="successful">Download any files you need before the results expire. </template><strong v-if="expiry">Access ends <time :datetime="job.expires_at">{{ expiry }}</time>.</strong></span><button class="leave-job-button" type="button" @click="$emit('forget')">Leave analysis and start another</button></div>
  </section>
</template>
