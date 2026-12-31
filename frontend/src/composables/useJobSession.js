import { onBeforeUnmount, ref, watch } from "vue";

import { api } from "../api.js";
import { withDeadline } from "../utils/deadline.js";
import {
  clearSessionCredential,
  loadSessionCredential,
  normalizeJobCredential,
  saveSessionCredential,
} from "../jobStore.js";
import { TERMINAL_STATUSES } from "../science.js";
import { revealSection } from "../utils/formatting.js";

const SESSION_KEY = `casandra:${import.meta.env.BASE_URL}:active-analysis-v1`;

function availableSessionStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function useJobSession(client = api, options = {}) {
  const storage = options.storage === undefined ? availableSessionStorage() : options.storage;
  const storageKey = options.storageKey || SESSION_KEY;
  const credential = ref(loadSessionCredential(storage, storageKey));
  const job = ref(null);
  const exampleJob = ref(null);
  const pollError = ref("");
  const cancelling = ref(false);
  let cancelController;
  let pollTimer;
  let pollController;
  let revealTimer;
  let expiryTimer;
  let verifiedJob;

  function stopPolling() {
    window.clearTimeout(pollTimer);
    pollController?.abort();
    pollController = undefined;
  }

  function stopCancellation() {
    cancelController?.abort();
    cancelController = undefined;
    cancelling.value = false;
  }

  function scheduleReveal(id, focusSelector) {
    window.clearTimeout(revealTimer);
    revealTimer = window.setTimeout(() => {
      revealTimer = undefined;
      revealSection(id, focusSelector);
    }, 50);
  }

  function onAccessFailure({ credential: failed, status }) {
    const current = credential.value;
    if (!current || failed?.jobId !== current.jobId || failed.accessToken !== current.accessToken ||
        ![401, 403, 410].includes(status)) return;
    forget();
    pollError.value = status === 410
      ? "Access to these results has expired. This tab has cleared its private link."
      : "This link no longer grants access. Reopen the correct private analysis link.";
  }

  function scheduleExpiry(current) {
    window.clearTimeout(expiryTimer);
    if (!current?.expiresAt) return;
    function expire() {
      if (current !== credential.value) return;
      const remaining = Date.parse(current.expiresAt) - Date.now();
      if (remaining > 0) {
        expiryTimer = window.setTimeout(expire, Math.min(remaining, 2_147_483_647));
      } else {
        onAccessFailure({ credential: current, status: 410 });
      }
    }
    expire();
  }

  function dispose() {
    window.clearTimeout(expiryTimer);
    stopPolling();
    stopCancellation();
    window.clearTimeout(revealTimer);
    revealTimer = undefined;
  }

  function statusFor(response, current) {
    const latest = response?.job || response;
    const terminal = TERMINAL_STATUSES.has(latest?.status);
    if (latest?.job_id !== current.jobId || !(terminal || ["queued", "running"].includes(latest.status))) {
      throw new Error("Unexpected job status response. Checking again.");
    }
    return latest;
  }

  function accept(response, current) {
    const latest = statusFor(response, current);
    const terminal = TERMINAL_STATUSES.has(latest.status);
    if (latest.expires_at && latest.expires_at !== current.expiresAt) {
      // Updating the expiry must not open another polling session.
      // Validate syntax first. Already-expired results clear the tab once
      // instead of starting another round of status requests.
      const saved = normalizeJobCredential({ ...current, expiresAt: latest.expires_at }, 0);
      current.expiresAt = saved.expiresAt;
      scheduleExpiry(current);
      if (current !== credential.value) return true;
      saveSessionCredential(storage, storageKey, saved);
    }
    job.value = latest;
    pollError.value = "";
    if (terminal) {
      stopPolling();
      stopCancellation();
    }
    return terminal;
  }

  async function poll() {
    const current = credential.value;
    if (!current) return;
    const handle = new AbortController();
    pollController = handle;
    try {
      const response = await withDeadline(
        signal => client.getJob(current.jobId, current.accessToken, { signal }),
        15_000, "The status request timed out. Checking again.", handle.signal,
      );
      if (pollController !== handle || credential.value !== current) return;
      if (!accept(response, current)) pollTimer = window.setTimeout(poll, 2_500);
    } catch (error) {
      if (pollController !== handle || credential.value !== current) return;
      const gone = [401, 403, 404, 410].includes(error.status);
      if (gone) {
        credential.value = null;
        job.value = null;
      }
      pollError.value = error.message || "Job status could not be refreshed.";
      if (!gone) pollTimer = window.setTimeout(poll, 5_000);
    } finally {
      if (pollController === handle) pollController = undefined;
    }
  }

  watch(credential, (next) => {
    stopPolling();
    stopCancellation();
    scheduleExpiry(next);
    if (next && next === credential.value) {
      saveSessionCredential(storage, storageKey, next);
      if (verifiedJob) {
        const ready = verifiedJob;
        verifiedJob = undefined;
        if (!accept(ready, next)) pollTimer = window.setTimeout(poll, 2_500);
      } else {
        void poll();
      }
    } else {
      clearSessionCredential(storage, storageKey);
    }
  }, { immediate: true, flush: "sync" });

  function onSubmitted(nextCredential, initialJob) {
    exampleJob.value = null;
    credential.value = nextCredential;
    job.value = initialJob;
    pollError.value = "";
    scheduleReveal("job-status", "#job-heading");
  }

  function onResumed(nextCredential, ...checkedStatus) {
    // When switching jobs, keep the current credential until the linked
    // job and its expiry are known to be valid.
    // Only the single-argument form starts an unverified initial recovery.
    // An empty or malformed success body for a switch is a failed check.
    const response = checkedStatus.length ? statusFor(checkedStatus[0], nextCredential) : null;
    const next = response?.expires_at
      ? normalizeJobCredential({ ...nextCredential, expiresAt: response.expires_at })
      : nextCredential;
    exampleJob.value = null;
    job.value = null;
    pollError.value = "";
    verifiedJob = response;
    credential.value = next;
    scheduleReveal("job-status", "#job-heading");
  }

  function onExampleCompleted(snapshot) {
    exampleJob.value = snapshot;
    scheduleReveal("example-result", "#results-heading");
  }

  function clearExample() {
    exampleJob.value = null;
  }

  async function cancel() {
    const current = credential.value;
    if (!current || cancelController || job.value?.cancel_requested || TERMINAL_STATUSES.has(job.value?.status)) return;
    const handle = new AbortController();
    cancelController = handle;
    cancelling.value = true;
    pollError.value = "";
    try {
      const response = await withDeadline(
        signal => client.cancelJob(current.jobId, current.accessToken, { signal }),
        15_000, "Cancellation could not be confirmed. Check the current job status.", handle.signal,
      );
      if (cancelController !== handle || credential.value !== current) return;
      if (!accept(response, current)) {
        // A pending poll may have been issued before the cancellation.
        stopPolling();
        pollTimer = window.setTimeout(poll, 2_500);
      }
    } catch (error) {
      if (cancelController === handle && credential.value === current) {
        pollError.value = error.message || "The cancellation request failed.";
        onAccessFailure({ credential: current, status: error.status });
      }
    } finally {
      if (cancelController === handle) stopCancellation();
    }
  }

  function forget() {
    window.clearTimeout(revealTimer);
    revealTimer = undefined;
    credential.value = null;
    job.value = null;
    pollError.value = "";
  }

  onBeforeUnmount(dispose);
  return {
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
  };
}
