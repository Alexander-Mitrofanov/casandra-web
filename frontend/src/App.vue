<script setup>
import { onBeforeUnmount, onMounted, ref } from "vue";

import ExampleNote from "./components/shell/ExampleNote.vue";
import AnalysisForm from "./components/submission/AnalysisForm.vue";
import JobProgress from "./components/jobs/JobProgress.vue";
import ResultsView from "./components/results/ResultsView.vue";
import HeroHeader from "./components/shell/HeroHeader.vue";
import SiteFooter from "./components/shell/SiteFooter.vue";
import { api } from "./api.js";
import { withDeadline } from "./utils/deadline.js";
import { useJobSession } from "./composables/useJobSession.js";
import { useServiceConfig } from "./composables/useServiceConfig.js";
import { clearJobRecoveryLink, parseJobRecoveryLink } from "./jobStore.js";

const { service, limits, refresh } = useServiceConfig();
const {
  credential,
  job,
  exampleJob,
  pollError,
  cancelling,
  onSubmitted,
  onAccessFailure,
  onResumed,
  onExampleCompleted,
  clearExample,
  cancel,
  forget,
} = useJobSession();

const recoveryLinkError = ref("");
const posting = ref(false);
const requested = ref(null);
const switching = ref(false);
let request;

function dismissLink() {
  request?.abort();
  request = undefined;
  requested.value = null;
  switching.value = false;
  recoveryLinkError.value = "";
}

async function switchToLinkedJob() {
  if (posting.value || !requested.value || switching.value) return;
  const next = requested.value;
  switching.value = true;
  recoveryLinkError.value = "";
  request = new AbortController();
  try {
    const status = await withDeadline(
      signal => api.getJob(next.jobId, next.accessToken, { signal }),
      15_000, "The linked job did not respond.", request.signal,
    );
    if (requested.value !== next || posting.value) return;
    onResumed(next, status);
    dismissLink();
  } catch {
    if (requested.value === next) {
      recoveryLinkError.value = "Could not open the linked analysis. Check that the link is valid and unexpired.";
    }
  } finally {
    if (requested.value === next) switching.value = false;
  }
}

function resumeFromPrivateLink() {
  let nextCredential;
  try {
    nextCredential = parseJobRecoveryLink(window.location.href);
    if (!nextCredential) return;
    dismissLink();
    const current = credential.value;
    if (current?.jobId === nextCredential.jobId && current.accessToken === nextCredential.accessToken) return;
    if (current || posting.value) requested.value = nextCredential;
    else onResumed(nextCredential);
  } catch (error) {
    // A malformed recovery request supersedes even a switch already in flight.
    dismissLink();
    recoveryLinkError.value = error.message || "This private analysis link is invalid.";
  } finally {
    clearJobRecoveryLink(window);
  }
}

onMounted(() => {
  resumeFromPrivateLink();
  window.addEventListener("hashchange", resumeFromPrivateLink);
});
onBeforeUnmount(() => {
  request?.abort();
  window.removeEventListener("hashchange", resumeFromPrivateLink);
});
</script>

<template>
  <div id="top" class="site-shell">
    <HeroHeader :service="service" @refresh="refresh"/>
    <main id="main-content">
      <p v-if="['offline', 'degraded', 'busy'].includes(service.state)" class="availability-note">
        {{ service.releaseIssue || (service.state === 'busy' ? 'The service has reached capacity.' : service.state === 'degraded' ? 'The service cannot confirm availability.' : 'The service did not respond normally.') }}
        You can <a href="?guide=1#examples" target="_blank" rel="noopener noreferrer">explore saved examples</a> while uploads are paused. Check the service again before starting a new job.
      </p>
      <AnalysisForm :service="service" :limits="limits" :has-active-job="Boolean(credential || switching)" @posting="posting = $event" @submitted="onSubmitted" @recheck="refresh" @example-completed="onExampleCompleted" @example-cleared="clearExample"/>
      <section v-if="requested" class="availability-note switch-analysis" aria-label="Another private link">
        <p role="status">Another private link was opened.
          <template v-if="posting">Wait for this submission to finish before switching.</template>
          <template v-else-if="credential">Save the current private link before switching. Only one analysis stays in this tab.</template>
        </p>
        <button type="button" class="fresh-run" :disabled="posting || switching" @click="switchToLinkedJob">Open linked analysis</button>
        <button type="button" class="fresh-run" @click="dismissLink">{{ credential ? "Keep current analysis" : "Dismiss link" }}</button>
      </section>
      <p v-if="recoveryLinkError" class="poll-error" role="alert">{{ recoveryLinkError }}</p>
      <div v-if="exampleJob" id="example-result" class="result-anchor"><ExampleNote :job="exampleJob" :service="service"/><ResultsView :job="exampleJob" :max-artifact-bytes="limits.maxArtifactBytes"/></div>
      <div v-if="credential" id="job-status" class="job-anchor"><JobProgress :key="credential.jobId" :job="job || {}" :credential="credential" :cancelling="cancelling" @cancel="cancel" @forget="forget"/><ResultsView @access-failure="onAccessFailure" :key="'job:' + credential.jobId" :job="job" :credential="credential" :max-artifact-bytes="limits.maxArtifactBytes"/></div>
      <p v-if="pollError" class="poll-error" role="alert">{{ pollError }}</p>
    </main>
    <SiteFooter :service="service"/>
  </div>
</template>
