import { defineComponent } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";

import { useJobSession } from "../src/composables/useJobSession.js";
import { serializeJobCredential } from "../src/jobStore.js";

const credential = {
  jobId: "0123456789abcdef0123456789abcdef",
  accessToken: "abcdefghijklmnopqrstuvwxyzABCDEFGH123456789_-",
  expiresAt: null,
};

function mountSession(client, options) {
  return mount(defineComponent({
    setup() {
      return useJobSession(client, options);
    },
    template: "<div />",
  }));
}

describe("asynchronous job session", () => {
  it.each([401, 403, 410])("forgets the same credential on an HTTP %i result error", async status => {
    const view = mountSession({ getJob: vi.fn().mockResolvedValue({ job_id: credential.jobId, status: "completed" }) });
    view.vm.onResumed({ ...credential });
    await flushPromises();
    view.vm.onAccessFailure({ credential, status });
    expect(view.vm.credential).toBeNull();
    expect(view.vm.job).toBeNull();
    expect(view.vm.pollError).toContain(status === 410 ? "expired" : "access");
    view.unmount();
  });

  it("retains a valid session on a missing file or an obsolete token error", async () => {
    const view = mountSession({ getJob: vi.fn().mockResolvedValue({ job_id: credential.jobId, status: "completed" }) });
    view.vm.onResumed({ ...credential });
    await flushPromises();
    view.vm.onAccessFailure({ credential, status: 404 });
    view.vm.onAccessFailure({ credential: { ...credential, accessToken: "Z".repeat(43) }, status: 410 });
    expect(view.vm.credential).toEqual(credential);
    expect(view.vm.job.status).toBe("completed");
    view.unmount();
  });

  it.each([-1000, 1500])("expires an open result in this tab, delay %i ms", async delay => {
    vi.useFakeTimers();
    try {
      const storageKey = "expire-current";
      const response = { job_id: credential.jobId, status: "completed",
        expires_at: new Date(Date.now() + delay).toISOString() };
      const client = { getJob: vi.fn().mockResolvedValue(response) };
      const view = mountSession(client, { storageKey });
      view.vm.onResumed({ ...credential });
      await vi.advanceTimersByTimeAsync(1);
      if (delay > 0) expect(view.vm.job.status).toBe("completed");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(client.getJob).toHaveBeenCalledOnce();
      expect(view.vm.credential).toBeNull();
      expect(sessionStorage.getItem(storageKey)).toBeNull();
      expect(view.vm.pollError).toContain("expired");
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it("a previously scheduled expiry cannot close a different result", async () => {
    vi.useFakeTimers();
    try {
      const next = { ...credential, jobId: "Z".repeat(32) };
      const client = { getJob: vi.fn()
        .mockResolvedValueOnce({ job_id: credential.jobId, status: "completed",
          expires_at: new Date(Date.now() + 1200).toISOString() })
        .mockResolvedValueOnce({ job_id: next.jobId, status: "completed" }) };
      const view = mountSession(client);
      view.vm.onResumed({ ...credential });
      await vi.advanceTimersByTimeAsync(1);
      view.vm.onResumed(next);
      await vi.advanceTimersByTimeAsync(1500);
      expect(view.vm.job.job_id).toBe(next.jobId);
      expect(view.vm.pollError).toBe("");
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it("cancels a pending reveal when the session is disposed", () => {
    vi.useFakeTimers();
    const wrapper = mountSession({ getJob: vi.fn() });
    wrapper.vm.onExampleCompleted({ status: "completed" });
    expect(vi.getTimerCount()).toBe(1);

    wrapper.unmount();

    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it("stores and clears a completed built-in analysis without creating a private credential", () => {
    const wrapper = mountSession({ getJob: vi.fn() });
    const completed = { status: "completed", summary: { analysis_mode: "metagenomic" } };
    wrapper.vm.onExampleCompleted(completed);
    expect(wrapper.vm.exampleJob).toEqual(completed);
    expect(wrapper.vm.credential).toBeNull();
    wrapper.vm.clearExample();
    expect(wrapper.vm.exampleJob).toBeNull();
    wrapper.unmount();
  });

  it("polls with the private credential and adopts the terminal result", async () => {
    const completed = { job_id: credential.jobId, status: "completed", phase: "completed", summary: { schema_version: "1.0.0" } };
    const client = { getJob: vi.fn().mockResolvedValue({ job: completed }) };
    const wrapper = mountSession(client);
    wrapper.vm.onSubmitted(credential, { status: "queued", phase: "queued" });
    await flushPromises();
    expect(client.getJob).toHaveBeenCalledWith(credential.jobId, credential.accessToken, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(wrapper.vm.job).toEqual(completed);
    wrapper.unmount();
  });

  it("forgets an unauthorized or expired remote job", async () => {
    const error = Object.assign(new Error("Results expired"), { status: 410 });
    const client = { getJob: vi.fn().mockRejectedValue(error) };
    const wrapper = mountSession(client);
    wrapper.vm.onResumed(credential);
    await flushPromises();
    expect(wrapper.vm.credential).toBeNull();
    expect(wrapper.vm.pollError).toBe("Results expired");
    wrapper.unmount();
  });

  it("restores the active analysis after a same-tab reload", async () => {
    const storageKey = "casandra:test:reload";
    sessionStorage.setItem(storageKey, serializeJobCredential(credential));
    const completed = { job_id: credential.jobId, status: "completed", phase: "completed" };
    const client = { getJob: vi.fn().mockResolvedValue({ job: completed }) };
    const wrapper = mountSession(client, { storage: sessionStorage, storageKey });
    await flushPromises();
    expect(wrapper.vm.credential).toEqual(credential);
    expect(client.getJob).toHaveBeenCalledWith(credential.jobId, credential.accessToken, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    wrapper.vm.forget();
    await flushPromises();
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    wrapper.unmount();
  });
});

function pendingResponse() {
  let finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  return { wait, finish };
}

describe("private job request races", () => {
  const running = { job_id: credential.jobId, status: "running" };
  const completed = { ...running, status: "completed" };
  const cancelled = { ...running, status: "cancelled" };
  const other = { ...credential, jobId: "c".repeat(32) };

  it("discards a late cancellation from a different recovery link", async () => {
    const delayed = pendingResponse();
    const client = {
      getJob: vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce({ ...completed, job_id: other.jobId }),
      cancelJob: vi.fn(() => delayed.wait),
    };
    const view = mountSession(client);
    view.vm.onResumed(credential);
    await flushPromises();
    const first = view.vm.cancel();
    view.vm.onResumed(other);
    await flushPromises();
    delayed.finish({ job: cancelled });
    await first;
    expect(view.vm.job).toEqual({ ...completed, job_id: other.jobId });
    expect(view.vm.credential).toEqual(other);
    expect(view.vm.pollError).toBe("");
    expect(view.vm.cancelling).toBe(false);
    view.unmount();
  });

  it("ignores an obsolete cancellation after a terminal poll", async () => {
    const status = pendingResponse();
    const delayed = pendingResponse();
    const client = { getJob: vi.fn(() => status.wait), cancelJob: vi.fn(() => delayed.wait) };
    const view = mountSession(client);
    view.vm.onSubmitted(credential, running);
    await flushPromises();
    const request = view.vm.cancel();
    status.finish(completed);
    await flushPromises();
    delayed.finish({ job: { ...running, cancel_requested: true } });
    await request;
    expect(view.vm.job).toEqual(completed);
    view.unmount();
  });

  it("ignores an obsolete poll after cancellation has become terminal", async () => {
    const status = pendingResponse();
    const view = mountSession({ getJob: () => status.wait, cancelJob: async () => ({ job: cancelled }) });
    view.vm.onSubmitted(credential, running);
    await flushPromises();
    await view.vm.cancel();
    status.finish(running);
    await flushPromises();
    expect(view.vm.job).toEqual(cancelled);
    view.unmount();
  });

  it.each([null, {}, { job: { job_id: "bad", status: "completed" } },
    { job_id: credential.jobId, status: "incomplete" }])("preserves the job on a malformed GET %j", async payload => {
    const view = mountSession({ getJob: async () => payload });
    view.vm.onSubmitted(credential, running);
    await flushPromises();
    expect(view.vm.job).toEqual(running);
    expect(view.vm.pollError).toMatch(/invalid|unexpected/i);
    view.unmount();
  });

  it("bounds status and cancellation reads, never issuing a second DELETE", async () => {
    vi.useFakeTimers();
    const pending = () => new Promise(() => {});
    const client = { getJob: vi.fn(pending), cancelJob: vi.fn(pending) };
    const view = mountSession(client);
    try {
      view.vm.onSubmitted(credential, running);
      await vi.advanceTimersByTimeAsync(1);
      void view.vm.cancel();
      await vi.advanceTimersByTimeAsync(16_000);
      expect(client.getJob.mock.calls[0][2].signal.aborted).toBe(true);
      expect(client.cancelJob.mock.calls[0][2].signal.aborted).toBe(true);
      expect(view.vm.cancelling).toBe(false);
      expect(view.vm.pollError).not.toBe("");
      await vi.advanceTimersByTimeAsync(6_000);
      expect(client.getJob).toHaveBeenCalledTimes(2);
      expect(client.cancelJob).toHaveBeenCalledOnce();
      view.vm.forget();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(client.getJob).toHaveBeenCalledTimes(2);
      expect(view.vm.pollError).toBe("");
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("stores an expiry without requesting a completed job twice", async () => {
    const latest = { ...completed, expires_at: "2099-01-01T00:00:00Z" };
    const client = { getJob: vi.fn().mockResolvedValue(latest) };
    const view = mountSession(client, { storage: sessionStorage, storageKey: "expiry" });
    view.vm.onResumed(credential);
    await flushPromises();
    expect(client.getJob).toHaveBeenCalledOnce();
    expect(view.vm.credential.expiresAt).toBe(latest.expires_at);
    expect(sessionStorage.getItem("expiry")).toContain(latest.expires_at);
    view.unmount();
  });
});
