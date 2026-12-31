import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/vue";

import { verifyArtifact } from "../src/utils/integrity.js";
import { loadExampleJob, loadExampleInput, inputAsset } from "../src/examples.js";
import ExampleDownload from "../src/components/shell/ExampleDownload.vue";
import { cassetteEvidence } from "../src/utils/resultTables.js";
import DownloadsPanel from "../src/components/results/DownloadsPanel.vue";
import release from "../release.json";
import { exampleJob, exampleFetch } from "./exampleFixtures.js";

const mode = "classify_cassette";
function serve(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true, json: async () => value, text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  })));
}
afterEach(() => vi.unstubAllGlobals());

describe("publication input files and result guidance", () => {
  it.each([true, false])("verifies the input before creating a download (valid %s)", async valid => {
    if (valid) vi.stubGlobal("fetch", vi.fn(exampleFetch()));
    else serve("stale bytes");
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(ExampleDownload, { props: { mode, label: "Download FASTA" } });
    await fireEvent.click(screen.getByRole("button", { name: "Download FASTA" }));
    if (valid) await waitFor(() => expect(save).toHaveBeenCalledOnce());
    else {
      expect(await screen.findByRole("alert")).toHaveTextContent("checksum differs");
      expect(save).not.toHaveBeenCalled();
    }
  });

  it("explains the scope of genomic features and where to find all translations", () => {
    render(DownloadsPanel, { props: { job: exampleJob("complete_genome") } });
    const help = screen.getByText(/individual initial negatives/);
    expect(help).toHaveTextContent("protein-predictions.jsonl");
    expect(help).toHaveTextContent("casandra/protein_predictions.jsonl");
  });

  it("distinguishes an inapplicable gate from a missing genome gate", () => {
    const gate = row => cassetteEvidence(row).find(x => x.label === "Evidence gate").value;
    expect(gate(exampleJob(mode).summary.cassette_classification)).toBe("Not applied to ordered proteins");
    expect(gate({})).toBe("Not reported");
  });
});

describe("private result fingerprints", () => {
  it.each([{}, { size_bytes: 0 }, { sha256: "f".repeat(64) }, { sha256: "x", size_bytes: 0 }])(
    "requires both the SHA-256 and length before a transfer is accepted", async item => {
      await expect(verifyArtifact(new Blob(), item)).rejects.toThrow("missing or invalid");
    },
  );
});

describe("integrity of saved public examples", () => {
  it.each(["summary", "interactive_results", "artifact", "unlisted"])("never opens substituted %s data", async part => {
    const job = exampleJob(mode);
    if (part === "summary") job.summary.provenance.casandra_program_version = "previous";
    if (part === "interactive_results") job.interactive_results.summary.provenance.casandra_manifest_sha256 = "f".repeat(64);
    if (part === "artifact") job.artifacts[0].sha256 = "c".repeat(64);
    if (part === "unlisted") job.artifacts.splice(1, 1);
    serve(job);
    await expect(loadExampleJob(mode)).rejects.toThrow(/different release|checksum/i);
  });

  it("does not load stale public input into a new submission", async () => {
    serve(">stale\nACGT");
    await expect(loadExampleInput(mode)).rejects.toThrow(/different release|checksum/i);
  });

  it.each(Object.keys(release.capture.modes))("uses release-specific input and result URLs for %s", async key => {
    const handler = vi.fn(exampleFetch());
    vi.stubGlobal("fetch", handler);
    const input = await loadExampleInput(key);
    const job = await loadExampleJob(key);
    const pins = release.capture.modes[key];
    expect(inputAsset(key)).toContain(pins.input_sha256);
    expect(handler.mock.calls[0][0]).toBe(inputAsset(key));
    expect(handler.mock.calls[1][0]).toContain(pins.job_sha256);
    expect(handler.mock.calls.every(([, options]) => options.cache === "no-store")).toBe(true);
    expect(input.sequence.startsWith(">")).toBe(true);
    expect(job.summary.provenance.casandra_program_version).toBe(release.model.program_version);
  });

  it("does not save HTML returned as a successful download", async () => {
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    serve("<html>outage</html>");
    render(DownloadsPanel, { props: { job: exampleJob(mode) } });
    await fireEvent.click(screen.getByRole("button", { name: /^JSON All reported features/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/different release|checksum/i));
    expect(save).not.toHaveBeenCalled();
  });
});
