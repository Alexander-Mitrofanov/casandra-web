import { createHash } from "node:crypto";
import { fireEvent, render, screen, waitFor } from "@testing-library/vue";
import { describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../src/api.js";
import ResultsView from "../src/components/results/ResultsView.vue";
import { matchesFeatureRelease, matchesSummaryRelease } from "../src/release.js";
import { validateExampleJob } from "../src/examples.js";
import { exampleJob } from "./exampleFixtures.js";
import { flushPromises } from "@vue/test-utils";

const mode = "classify_cassette";
function privateJob() {
  const job = exampleJob(mode);
  const credential = { jobId: job.job_id, accessToken: "Z".repeat(43) };
  const features = job.interactive_results;
  delete job.interactive_results;
  for (const artifact of job.artifacts) delete artifact.bundled_path;
  return { job, credential, features };
}

describe("private result delivery", () => {
  it.each(["bundle_id", "bundle_manifest_sha256", "runtime_version", "specificity_manifest_sha256"])(
    "checks the recorded %s in the feature file and rejects stale saved views", key => {
      const job = exampleJob(mode);
      expect(matchesSummaryRelease(job.summary)).toBe(true);
      expect(matchesFeatureRelease(job.interactive_results)).toBe(true);
      job.interactive_results.release_identity[key] = "other";
      expect(() => validateExampleJob(mode, job)).toThrow("different release");
    },
  );

  it("does not display authenticated detail from a different model even with a matching file checksum", async () => {
    const { job, credential, features } = privateJob();
    features.release_identity.bundle_id = "previous";
    const file = JSON.stringify(features);
    const artifact = job.artifacts.find(x => x.name === "casandra-results.json");
    artifact.sha256 = createHash("sha256").update(file).digest("hex");
    artifact.size_bytes = new Blob([file]).size;
    vi.spyOn(api, "downloadArtifact").mockResolvedValue(new Blob([file]));
    render(ResultsView, { props: { job, credential } });
    expect(await screen.findByText(/summary report different releases/)).toBeVisible();
    expect(screen.queryByLabelText(/Submitted protein sequence/i)).toBeNull();
    expect(screen.getByText(/Result version/).parentElement).toHaveTextContent(job.summary.provenance.casandra_manifest_sha256);
  });

  it("labels an older private job and keeps its files accessible", () => {
    const { job, credential } = privateJob();
    job.summary.provenance.casandra_program_version = "0.3.0.dev2";
    job.artifacts = job.artifacts.filter(a => a.role === "bundle");
    render(ResultsView, { props: { job, credential } });
    expect(screen.getByText(/different or incomplete release/)).toBeVisible();
    expect(screen.getByText(/Result version/).parentElement).toHaveTextContent("0.3.0.dev2");
    expect(screen.getByRole("button", { name: /casandra-results\.zip/ })).toBeVisible();
    expect(document.body.textContent).not.toContain(credential.accessToken);
  });

  it.each([401, 403, 410, 404])("handles HTTP %i during a manual download even without a summary", async status => {
    const { job, credential } = privateJob();
    job.summary = null;
    const fetch = vi.spyOn(api, "downloadArtifact").mockRejectedValue(new ApiError("Access error", status));
    const view = render(ResultsView, { props: { job, credential } });
    expect(screen.getByRole("heading", { name: "Result summary unavailable" })).toBeVisible();
    await fireEvent.click(screen.getByRole("button", { name: /casandra-results\.zip/ }));
    await flushPromises();
    expect(fetch).toHaveBeenCalledOnce();
    if (status === 404) expect(view.emitted()["access-failure"]).toBeUndefined();
    else expect(view.emitted()["access-failure"]).toEqual([[{ credential, status }]]);
  });

  it("does not accept an obsolete access failure after an analysis change", async () => {
    const { job, credential } = privateJob();
    let fail;
    const fetch = vi.spyOn(api, "downloadArtifact").mockImplementationOnce(() => new Promise((_, reject) => {
      fail = reject;
    }));
    const view = render(ResultsView, { props: { job, credential } });
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await view.rerender({ job: { job_id: "b".repeat(32), status: "running" }, credential: null });
    fail(new ApiError("Expired", 410));
    await flushPromises();
    expect(view.emitted()["access-failure"]).toBeUndefined();
  });

  it("surfaces expiry from automatic detail loading", async () => {
    const { job, credential } = privateJob();
    vi.spyOn(api, "downloadArtifact").mockRejectedValue(new ApiError("Expired", 410));
    const view = render(ResultsView, { props: { job, credential } });
    await waitFor(() => expect(view.emitted()["access-failure"]).toEqual([[{ credential, status: 410 }]]));
  });
});
