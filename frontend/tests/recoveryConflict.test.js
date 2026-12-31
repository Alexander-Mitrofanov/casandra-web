import { fireEvent, render, screen, waitFor } from "@testing-library/vue";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "../src/App.vue";
import { api, ApiError } from "../src/api.js";
import { buildJobRecoveryLink } from "../src/jobStore.js";

const first = { jobId: "a".repeat(32), accessToken: "x".repeat(43), expiresAt: null };
const second = { jobId: "b".repeat(32), accessToken: "y".repeat(43), expiresAt: null };
const job = id => ({ job_id: id, status: "running", options: { analysis_mode: "complete_genome" } });
const open = async credential => {
  window.history.replaceState(null, "", buildJobRecoveryLink(credential, location.href));
  window.dispatchEvent(new Event("hashchange"));
  await flushPromises();
};
const current = () => document.querySelector("#recovery-link").value;
function renderApp() {
  vi.spyOn(api, "health").mockResolvedValue({ status: "ok" });
  vi.spyOn(api, "config").mockResolvedValue({ api_version: "1.2.0" });
  vi.spyOn(api, "version").mockResolvedValue({});
  const get = vi.spyOn(api, "getJob").mockImplementation(async id => job(id));
  render(App);
  return get;
}
afterEach(() => window.history.replaceState(null, "", "/"));

describe("two private links in a tab", () => {
  it("protects the submitted draft and lets the user save its new link before switching", async () => {
    let finish;
    const get = renderApp();
    const submit = vi.spyOn(api, "submit").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const dna = document.querySelector("#sequence-input");
    await fireEvent.update(dna, ">first\nACGT");
    await fireEvent.click(await screen.findByRole("button", { name: "Run analysis" }));
    expect(submit).toHaveBeenCalledOnce();
    expect(dna).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Annotate Cas genes/ })).toBeDisabled();
    expect(screen.getByLabelText("Choose FASTA")).toBeDisabled();
    await fireEvent.drop(dna, { dataTransfer: { files: [new File([">different\nA"], "other.fa")] } });
    expect(dna).toHaveValue(">first\nACGT");
    await open(second);
    expect(location.hash).toBe("");
    expect(get).not.toHaveBeenCalled();
    const change = await screen.findByRole("button", { name: "Open linked analysis" });
    expect(change).toBeDisabled();
    finish({ job: job(first.jobId), access_token: first.accessToken });
    await waitFor(() => expect(change).toBeEnabled());
    expect(current()).toContain(first.jobId);
    expect(dna).toBeEnabled();
    await fireEvent.click(change);
    await waitFor(() => expect(current()).toContain(second.jobId));
    expect(get.mock.calls.map(([id]) => id)).toEqual([first.jobId, second.jobId]);
    expect(sessionStorage.getItem(sessionStorage.key(0))).not.toContain(first.accessToken);
  });

  it.each([403, 410])("retains the original job after a linked job returns %i", async status => {
    const get = renderApp();
    await open(first);
    expect(current()).toContain(first.jobId);
    get.mockRejectedValueOnce(new ApiError("Invalid or expired", status));
    await open(second);
    expect(current()).toContain(first.jobId);
    expect(location.hash).toBe("");
    await fireEvent.click(await screen.findByRole("button", { name: "Open linked analysis" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not open/i);
    expect(current()).toContain(first.jobId);
    expect(sessionStorage.getItem(sessionStorage.key(0))).toContain(first.accessToken);
    expect(sessionStorage.getItem(sessionStorage.key(0))).not.toContain(second.accessToken);
  });

  it.each([null, undefined, false, 0, "", {}, job(first.jobId),
    { job_id: second.jobId, status: "unavailable" },
    { ...job(second.jobId), expires_at: "invalid" },
    { ...job(second.jobId), expires_at: "2001-01-01T00:00:00Z" },
  ])("retains the first link on an unusable second job response %#", async invalid => {
    const get = renderApp();
    await open(first);
    get.mockResolvedValueOnce(invalid);
    await open(second);
    await fireEvent.click(await screen.findByRole("button", { name: "Open linked analysis" }));
    await flushPromises();
    expect(current()).toContain(first.jobId);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not open/i);
    const stored = sessionStorage.getItem(sessionStorage.key(0));
    expect(stored).toContain(first.accessToken);
    expect(stored).not.toContain(second.accessToken);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("supersedes a switch when a newer recovery link is malformed, pending=%s", async pending => {
    const get = renderApp();
    await open(first);
    await open(second);
    const change = await screen.findByRole("button", { name: "Open linked analysis" });
    let finish;
    if (pending) {
      get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await fireEvent.click(change);
      expect(change).toBeDisabled();
    }
    window.history.replaceState(null, "", "/#recover=v1.bad");
    window.dispatchEvent(new Event("hashchange"));
    await flushPromises();
    if (pending) finish(job(second.jobId));
    await flushPromises();
    expect(current()).toContain(first.jobId);
    expect(location.hash).toBe("");
    expect(screen.queryByRole("button", { name: "Open linked analysis" })).toBeNull();
    expect(screen.getByRole("alert")).toBeVisible();
    expect(sessionStorage.getItem(sessionStorage.key(0))).toContain(first.accessToken);
  });

  it("can keep the first job without transmitting the other credential", async () => {
    const get = renderApp();
    await open(first);
    await open(second);
    await fireEvent.click(await screen.findByRole("button", { name: "Keep current analysis" }));
    expect(current()).toContain(first.jobId);
    expect(get).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Open linked analysis" })).toBeNull();
  });
});
