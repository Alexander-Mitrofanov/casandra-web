import { fireEvent, render, screen, waitFor, within } from "@testing-library/vue";
import { describe, expect, it, vi } from "vitest";

import { createHash } from "node:crypto";
import { api } from "../src/api.js";
import DownloadsPanel from "../src/components/results/DownloadsPanel.vue";
import FeatureInspector from "../src/components/results/FeatureInspector.vue";
import GenomeMap from "../src/components/results/GenomeMap.vue";
import ProteinExplorer from "../src/components/results/ProteinExplorer.vue";
import ResultsView from "../src/components/results/ResultsView.vue";
import { exampleFetch, exampleJob } from "./exampleFixtures.js";

const credential = {
  jobId: "0123456789abcdef0123456789abcdef",
  accessToken: "abcdefghijklmnopqrstuvwxyzABCDEFGH123456789_-",
};

function sequence(key, value = "MSTNPKPQR") {
  return {
    key,
    label: "Submitted protein",
    molecule: "protein",
    orientation: "submitted_fasta_order",
    length: value.length,
    sha256: "a".repeat(64),
    sequence: value,
  };
}

function fastaRecords(value) {
  const records = [];
  let current = null;
  for (const line of String(value || "").trim().split(/\r?\n/)) {
    if (line.startsWith(">")) {
      current = { header: line.slice(1), sequence: "" };
      records.push(current);
    } else if (current) {
      current.sequence += line.trim();
    }
  }
  return records;
}

describe("interactive scientific results", () => {
  it.each(["complete_genome", "metagenomic", "annotate_cas_genes", "classify_cassette"])(
    "names interactive result regions and labels strand symbols on %s",
    (mode) => {
      const { container } = render(ResultsView, { props: { job: exampleJob(mode) } });
      for (const element of container.querySelectorAll(".map-canvas, .sequence-viewer")) {
        expect(element).toHaveAttribute("role", "region");
        expect(element.getAttribute("aria-label")).toBeTruthy();
      }
      for (const label of container.querySelectorAll(".map-legend, .result-pagination")) {
        expect(label).toHaveAttribute("role", "group");
      }
      if (mode === "complete_genome" || mode === "metagenomic") {
        expect(container.querySelector(".map-canvas")).toHaveAttribute("role", "region");
        const symbols = [...container.querySelectorAll(".strand")];
        expect(symbols.length).toBeGreaterThan(0);
        for (const symbol of symbols) {
          expect(symbol).toHaveAttribute("role", "img");
          expect(symbol.getAttribute("aria-label")).toMatch(/strand/i);
        }
      } else {
        expect(container.querySelector(".sequence-viewer")).toHaveAttribute("role", "region");
      }
    },
  );

  it.each(["complete_genome", "metagenomic", "annotate_cas_genes", "classify_cassette"])(
    "keeps labels, values and download names accessible on %s",
    (mode) => {
      const { container } = render(ResultsView, { props: { job: exampleJob(mode) } });
      const cards = container.querySelectorAll("dl#result-overview > div");
      expect(cards.length).toBeGreaterThanOrEqual(5);
      for (const card of cards) {
        expect([...card.children].map(element => element.tagName)).toEqual(["DT", "DD", "DD"]);
        expect(card.lastElementChild).toHaveClass("overview-note");
      }
      const buttons = [...container.querySelectorAll(".cassette-protein-block, .feature-quick-select-buttons button")];
      if (mode !== "annotate_cas_genes") expect(buttons.length).toBeGreaterThan(0);
      for (const item of buttons) {
        const words = [...item.children].map(node => node.textContent.trim()).join(" ");
        expect(item.getAttribute("aria-label")).toContain(words);
      }
      const preferred = [...container.querySelectorAll(".preferred-artifact-list button")];
      expect(preferred.length).toBeGreaterThan(0);
      for (const file of preferred) {
        expect(file).toHaveAccessibleName(/^(JSON|CSV|FASTA) .+ Download$/);
        expect(file).not.toHaveAttribute("aria-label");
      }
    },
  );

  it("keeps backend model identity out of visible feature details", () => {
    const modelId = "casandra-kira-2026-09-15-full-v1-protein";
    render(FeatureInspector, { props: { feature: {
      kind: "protein", feature_id: "test-cas9", result: "Cas9", is_cas: true,
      residue_count: 9, profile: "C25_Cas9_1", evidence: { model_id: modelId },
      sequences: [sequence("submitted_protein")],
    } } });
    expect(screen.getByRole("heading", { name: "test-cas9" })).toBeInTheDocument();
    expect(screen.getByText("C25_Cas9_1")).toBeInTheDocument();
    expect(screen.queryByText("Model", { exact: true })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(modelId);
  });

  it("focuses the captured Type II-A cassette and exposes button-based zoom", async () => {
    const completed = exampleJob("complete_genome");
    render(GenomeMap, { props: { summary: completed.summary, details: completed.interactive_results, showCrisprArrays: false } });
    await fireEvent.click(screen.getByRole("button", { name: "Select cassette II-A 854,751–860,064 bases" }));
    await fireEvent.click(screen.getByRole("button", { name: "Focus selection" }));
    const canvas = screen.getByLabelText("Genomic feature plot; hold Shift and scroll to zoom");
    expect(Number(canvas.dataset.viewStart)).toBeLessThanOrEqual(854_751);
    expect(Number(canvas.dataset.viewEnd)).toBeGreaterThanOrEqual(860_064);
    expect(Number(canvas.dataset.viewEnd) - Number(canvas.dataset.viewStart)).toBeLessThan(8_000);
    const initialZoom = Number(canvas.dataset.zoomLevel);
    await fireEvent.click(screen.getByRole("button", { name: "Zoom in on genome" }));
    expect(Number(canvas.dataset.zoomLevel)).toBeGreaterThan(initialZoom);
    await fireEvent.click(screen.getByRole("button", { name: "Zoom out on genome" }));
    expect(Number(canvas.dataset.zoomLevel)).toBeCloseTo(initialZoom, 2);
    await fireEvent.click(screen.getByRole("button", { name: "Back to full view" }));
    expect(canvas).toHaveAttribute("data-view-start", "1");
    expect(canvas).toHaveAttribute("data-view-end", "1852433");
  });

  it("zooms the genomic window only with Shift + scroll and restores the full view", async () => {
    const completed = exampleJob("complete_genome");
    render(GenomeMap, { props: {
      summary: completed.summary,
      details: completed.interactive_results,
      showCrisprArrays: false,
    } });

    const canvas = screen.getByLabelText("Genomic feature plot; hold Shift and scroll to zoom");
    const svg = canvas.querySelector("svg");
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 278, width: 1000, height: 278,
      toJSON: () => ({}),
    });
    const reset = screen.getByRole("button", { name: "Back to full view" });
    const status = screen.getByLabelText("Map zoom status");
    const selectedGene = screen.getByRole("button", { pressed: true, name: /Select Cas12c 144,524–145,402 bases/i });
    const allGeneSelectors = document.querySelectorAll("[data-quick-feature-id]").length;

    expect(reset).toBeDisabled();
    expect(status).toHaveTextContent(/^Full view · bases 1–1,852,433$/);
    expect(canvas).toHaveAttribute("data-view-start", "1");
    expect(canvas).toHaveAttribute("data-view-end", "1852433");
    expect(screen.getByText("Use Shift + scroll to zoom in/out")).toBeInTheDocument();

    const ordinaryWheel = new WheelEvent("wheel", {
      bubbles: true, cancelable: true, clientX: 500, deltaY: -100,
    });
    expect(canvas.dispatchEvent(ordinaryWheel)).toBe(true);
    expect(ordinaryWheel.defaultPrevented).toBe(false);
    expect(canvas).toHaveAttribute("data-zoom-level", "1.000");

    const zoomIn = () => {
      const event = new WheelEvent("wheel", {
        bubbles: true, cancelable: true, clientX: 500, deltaY: -100, shiftKey: true,
      });
      expect(canvas.dispatchEvent(event)).toBe(false);
      expect(event.defaultPrevented).toBe(true);
    };
    zoomIn();
    zoomIn();
    await waitFor(() => expect(Number(canvas.dataset.zoomLevel)).toBeGreaterThan(1.8));
    const zoomedTwice = Number(canvas.dataset.zoomLevel);
    expect(reset).toBeEnabled();
    expect(status).toHaveTextContent(/× · bases/);
    expect(document.querySelectorAll("[data-quick-feature-id]")).toHaveLength(allGeneSelectors);
    expect(selectedGene).toHaveAttribute("aria-pressed", "true");
    expect(Array.from(canvas.querySelectorAll('[data-feature-kind="cas_gene"]'))
      .some((row) => row.dataset.featureId === selectedGene.dataset.quickFeatureId)).toBe(false);

    await fireEvent.click(selectedGene);
    await waitFor(() => expect(Number(canvas.dataset.viewStart)).toBeLessThanOrEqual(144_524));
    expect(Number(canvas.dataset.viewEnd)).toBeGreaterThanOrEqual(145_402);
    expect(Array.from(canvas.querySelectorAll('[data-feature-kind="cas_gene"]'))
      .some((row) => row.dataset.featureId === selectedGene.dataset.quickFeatureId)).toBe(true);

    const zoomOut = new WheelEvent("wheel", {
      bubbles: true, cancelable: true, clientX: 500, deltaY: 100, shiftKey: true,
    });
    canvas.dispatchEvent(zoomOut);
    await waitFor(() => expect(Number(canvas.dataset.zoomLevel)).toBeLessThan(zoomedTwice));
    expect(Number(canvas.dataset.zoomLevel)).toBeGreaterThan(1);

    await fireEvent.click(reset);
    expect(canvas).toHaveAttribute("data-zoom-level", "1.000");
    expect(canvas).toHaveAttribute("data-view-start", "1");
    expect(canvas).toHaveAttribute("data-view-end", "1852433");
    expect(reset).toBeDisabled();
    expect(selectedGene).toHaveAttribute("aria-pressed", "true");
  });

  it("opens an arrays-off captured genomic feature with its exact sequence contents by keyboard", async () => {
    const completed = exampleJob("complete_genome");
    render(ResultsView, { props: { job: completed } });
    expect(screen.getByText("Saved example")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/precomput|illustrative|fabricat|not computed/i);
    const resultNav = screen.getByRole("navigation", { name: "Result sections" });
    for (const [name, target] of [[/Overview/i, "result-overview"], [/Explore results/i, "result-explorer"], [/Download files/i, "result-downloads"], [/Exact data/i, "result-tables"]]) {
      expect(within(resultNav).getByRole("link", { name })).toHaveAttribute("href", `#${target}`);
      expect(document.getElementById(target)).toBeInTheDocument();
    }

    expect(screen.getByRole("button", { pressed: true, name: /Cas gene/i })).toBeInTheDocument();
    const cas9Feature = completed.interactive_results.features.find((feature) => feature.kind === "cas_gene" && feature.result === "Cas9");
    const gene = screen.getByRole("button", { name: /Cas gene Cas9/i });
    await fireEvent.keyDown(gene, { key: "Enter" });
    expect(screen.getByRole("heading", { name: cas9Feature.feature_id })).toBeInTheDocument();
    expect(screen.getByLabelText("Translated Cas protein sequence")).toHaveTextContent(/^M/);
    expect(screen.queryByRole("button", { name: /CRISPR array/i })).not.toBeInTheDocument();
    expect(screen.getByText("CRISPR array detection was not requested for this analysis.")).toBeInTheDocument();
  });

  it("keeps array sequence inspection available for arrays-enabled live results", async () => {
    const arrayFeature = {
      kind: "crispr_array",
      feature_id: "array-demo",
      array_id: "array-demo",
      contig_id: "contig-demo",
      start: 10,
      end: 39,
      strand: "+",
      category: "Bona-fide",
      repeat_count: 3,
      spacer_count: 2,
      consensus_repeat: "GTTTA",
      spacers: ["AACCGG", "TTGGCC"],
      sequences: [
        { key: "array_source_forward", label: "Array interval", molecule: "dna", orientation: "source_forward", length: 30, sequence: "GTTTAAACCGGGTTTATTGGCCGTTTAACC" },
        { key: "consensus_repeat", label: "Consensus repeat", molecule: "dna", orientation: "reported_by_crispridentify", length: 5, sequence: "GTTTA" },
        { key: "spacer_1", label: "Spacer 1", molecule: "dna", orientation: "reported_array_order", length: 6, sequence: "AACCGG" },
        { key: "spacer_2", label: "Spacer 2", molecule: "dna", orientation: "reported_array_order", length: 6, sequence: "TTGGCC" },
      ],
    };
    render(FeatureInspector, { props: { feature: arrayFeature } });
    expect(screen.getByRole("heading", { name: "array-demo" })).toBeInTheDocument();
    expect(screen.getByLabelText("Consensus repeat sequence")).toHaveTextContent("GTTTA");
    const spacerList = screen.getByRole("list", { name: "Ordered spacer sequences" });
    expect(within(spacerList).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByLabelText("Spacer 1 sequence")).toHaveTextContent("AACCGG");
    expect(screen.getByLabelText("Spacer 2 sequence")).toHaveTextContent("TTGGCC");
    expect(within(screen.getByRole("list", { name: "Ordered CRISPR repeat and spacer composition" })).getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByLabelText("Array interval on submitted source sequence")).toHaveTextContent("GTTTAAACCGGGTTTATTGGCCGTTTAACC");

    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    let copiedFasta = "";
    try {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
      await fireEvent.click(screen.getByRole("button", { name: "Copy all sequences in array-demo" }));
      copiedFasta = writeText.mock.calls.at(-1)[0];
    } finally {
      if (previousClipboard) Object.defineProperty(navigator, "clipboard", previousClipboard);
      else delete navigator.clipboard;
    }
    const copiedRecords = fastaRecords(copiedFasta);
    const expectedSequences = arrayFeature.sequences;
    expect(copiedRecords.map((record) => record.header.split(/\s/)[0].split("|").at(-1))).toEqual(expectedSequences.map((item) => item.key));
    expect(copiedRecords.map((record) => record.sequence)).toEqual(expectedSequences.map((item) => item.sequence));

    const saved = [];
    const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:array-contents");
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() {
      saved.push({ href: this.href, filename: this.download });
    });
    await fireEvent.click(screen.getByRole("button", { name: "Download all sequences in array-demo as FASTA" }));
    const downloadedBlob = objectUrl.mock.calls.at(-1)[0];
    expect(downloadedBlob).toBeInstanceOf(Blob);
    expect(downloadedBlob.type).toBe("text/x-fasta;charset=utf-8");
    expect(await downloadedBlob.text()).toBe(copiedFasta);
    expect(saved).toEqual([{ href: "blob:array-contents", filename: "array-demo-array-contents.fna" }]);
  });

  it.each(["complete_genome", "annotate_cas_genes", "classify_cassette", "metagenomic"])("keeps every result section directly reachable in %s", (mode) => {
    render(ResultsView, { props: { job: exampleJob(mode) } });
    const navigation = screen.getByRole("navigation", { name: "Result sections" });
    expect(within(navigation).getAllByRole("link")).toHaveLength(5);
    expect(within(navigation).getByRole("link", { name: "Specificity" })).toHaveAttribute("href", "#result-specificity");
    expect(document.getElementById("result-specificity")).toHaveAttribute("aria-labelledby", "specificity-heading");
    for (const [name, target] of [[/Overview/i, "result-overview"], [/Explore results/i, "result-explorer"], [/Download files/i, "result-downloads"], [/Exact data/i, "result-tables"]]) {
      expect(within(navigation).getByRole("link", { name })).toHaveAttribute("href", `#${target}`);
      expect(document.getElementById(target)).toBeInTheDocument();
    }
    const downloads = within(document.getElementById("result-downloads"));
    expect(document.getElementById("result-explorer").nextElementSibling).toHaveClass("specificity-evidence");
    expect(document.querySelector(".specificity-evidence").nextElementSibling).toBe(document.getElementById("result-downloads"));
    expect(downloads.getAllByRole("button", { name: /^JSON .* Download$/i }).length).toBeGreaterThan(0);
    expect(downloads.getAllByRole("button", { name: /^CSV .* Download$/i }).length).toBeGreaterThan(0);
    expect(downloads.getAllByRole("button", { name: /^FASTA .* Download$/i }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Technical artifacts and complete bundle/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Review flags")).not.toBeInTheDocument();
    expect(screen.queryByText("Reproducibility")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Scientific warnings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Model and schema provenance" })).not.toBeInTheDocument();
  });

  it("preserves non-contiguous reported spacer positions without adding per-spacer controls", () => {
    render(FeatureInspector, { props: { feature: {
      kind: "crispr_array",
      feature_id: "array-with-omission",
      repeat_count: 4,
      consensus_repeat: "GTTTA",
      spacers: ["AACCGG", "TTGGCC"],
      spacer_indices: [1, 3],
    } } });

    const spacerList = screen.getByRole("list", { name: "Ordered spacer sequences" });
    expect(within(spacerList).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringContaining("Spacer 1"),
      expect.stringContaining("Spacer 3"),
    ]);
    const composition = screen.getByRole("list", { name: "Ordered CRISPR repeat and spacer composition" });
    expect(within(composition).getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual([
      "Repeat 1, represented by the reported consensus repeat", "Spacer 1",
      "Repeat 2, represented by the reported consensus repeat",
      "Repeat 3, represented by the reported consensus repeat", "Spacer 3",
      "Repeat 4, represented by the reported consensus repeat",
    ]);
    expect(screen.queryByRole("button", { name: /^Spacer /i })).not.toBeInTheDocument();
  });

  it("keeps Cas and no-cas protein calls graphical, selectable, and sequence-bearing", async () => {
    const summary = {
      analysis_mode: "annotate_cas_genes",
      protein_predictions: [
        { protein_id: "cas3", input_index: 0, is_cas: true, result: "Cas3", type: "I", score_margin: 4.2 },
        { protein_id: "other", input_index: 1, is_cas: false, result: "no cas", score_margin: -1.1 },
      ],
    };
    const details = {
      features: [
        { kind: "protein", feature_id: "cas3", protein_id: "cas3", input_index: 0, is_cas: true, result: "Cas3", type: "I", score_margin: 4.2, sequences: [sequence("protein")] },
        { kind: "protein", feature_id: "other", protein_id: "other", input_index: 1, is_cas: false, result: "no cas", score_margin: -1.1, sequences: [sequence("protein", "VVVVVVVV")] },
      ],
    };
    render(ProteinExplorer, { props: { summary, details } });

    expect(screen.getByRole("img", { name: /Cas and no-cas composition/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "cas3" })).toBeInTheDocument();
    const noCas = screen.getByRole("button", { name: /other: no cas; score margin -1.100/i });
    await fireEvent.click(noCas);
    expect(screen.getByRole("heading", { name: "other" })).toBeInTheDocument();
    expect(screen.getByText(/No Cas profile passed the model decision rule/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Submitted protein sequence")).toHaveTextContent("VVVVVVVV");
  });

  it("shows a coordinate-free, ordered cassette with every submitted protein selectable", async () => {
    const summary = {
      analysis_mode: "classify_cassette",
      protein_predictions: [
        { protein_id: "cas10", input_index: 0, residue_count: 120, is_cas: true, result: "Cas10", type: "III" },
        { protein_id: "other", input_index: 1, residue_count: 40, is_cas: false, result: "no cas" },
        { protein_id: "cas7", input_index: 2, residue_count: 90, is_cas: true, result: "Cas7", type: "III" },
      ],
      cassette_classification: { result: "III-A", type: "III", subtype: "III-A", method: "ordered" },
    };
    const details = {
      features: summary.protein_predictions.map((row) => ({ ...row, kind: "protein", feature_id: row.protein_id, sequences: [sequence("protein")] })),
    };
    render(ProteinExplorer, { props: { summary, details } });

    const lane = screen.getByRole("list", { name: "Ordered submitted proteins" });
    expect(screen.getByRole("heading", { name: "cas10" })).toBeInTheDocument();
    const items = within(lane).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items.map((item) => within(item).getByRole("button").textContent)).toEqual([
      expect.stringContaining("cas10"),
      expect.stringContaining("other"),
      expect.stringContaining("cas7"),
    ]);
    await fireEvent.click(within(items[1]).getByRole("button"));
    expect(screen.getByRole("heading", { name: "other" })).toBeInTheDocument();
    expect(screen.getByText(/coordinate-free protein set/i)).toBeInTheDocument();
  });

  it("loads complete details through the authenticated artifact route", async () => {
    const details = {
      schema_version: "1.0.0",
      analysis_mode: "annotate_cas_genes",
      sources: [{ id: "protein_a", length: 9, molecule: "protein" }],
      features: [{ kind: "protein", feature_id: "protein_a", protein_id: "protein_a", input_index: 0, is_cas: true, result: "Cas3", score_margin: 3.1, sequences: [sequence("protein")] }],
    };
    const bytes = JSON.stringify(details);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    vi.spyOn(api, "downloadArtifact").mockResolvedValue(new Blob([bytes]));
    const job = {
      job_id: credential.jobId,
      status: "completed",
      options: { analysis_mode: "annotate_cas_genes" },
      summary: {
        schema_version: "1.1.0",
        analysis_mode: "annotate_cas_genes",
        overview: { protein_count: 1, cas_protein_count: 1 },
        protein_predictions: [{ protein_id: "protein_a", input_index: 0, is_cas: true, result: "Cas3", score_margin: 3.1 }],
        provenance: {},
      },
      artifacts: [{ artifact_id: "detail-artifact", name: "casandra-results.json", role: "results", format: "json", scope: "all_features", size_bytes: bytes.length, sha256 }],
    };

    render(ResultsView, { props: { job, credential, maxArtifactBytes: 10_000 } });
    await waitFor(() => expect(api.downloadArtifact).toHaveBeenCalledWith(
      credential.jobId,
      "detail-artifact",
      credential.accessToken,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
    await waitFor(() => expect(screen.getByRole("button", { name: /protein_a: Cas3/i })).toBeInTheDocument());
    await fireEvent.click(screen.getByRole("button", { name: /protein_a: Cas3/i }));
    expect(await screen.findByLabelText("Submitted protein sequence")).toHaveTextContent("MSTNPKPQR");
  });

  it("lets the user choose FASTA, CSV, or JSON without exposing the access key", async () => {
    const artifacts = [
      { artifact_id: "json", name: "casandra-results.json", role: "results", format: "json", scope: "all_features", size_bytes: 120, sha256: "1".repeat(64) },
      { artifact_id: "csv", name: "casandra-results.csv", role: "results", format: "csv", scope: "all_features", size_bytes: 90, sha256: "2".repeat(64) },
      { artifact_id: "fasta", name: "cas-proteins.faa", role: "sequences", format: "fasta", scope: "cas_proteins", molecule: "protein", size_bytes: 11, sha256: createHash("sha256").update(">cas3\nMSTN\n").digest("hex") },
      { artifact_id: "zip", name: "casandra-results.zip", role: "bundle", format: "zip", scope: "all_artifacts", size_bytes: 400, sha256: "4".repeat(64) },
    ];
    vi.spyOn(api, "downloadArtifact").mockResolvedValue(new Blob([">cas3\nMSTN\n"], { type: "text/x-fasta" }));
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(DownloadsPanel, { props: { job: { artifacts }, credential } });

    expect(screen.getByRole("button", { name: /^JSON All reported features .* Download$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^CSV All reported features .* Download$/ })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: /Detected Cas proteins/i }));
    await waitFor(() => expect(api.downloadArtifact).toHaveBeenCalledWith(
      credential.jobId,
      "fasta",
      credential.accessToken,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
    expect(document.body.textContent).not.toContain(credential.accessToken);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(screen.queryByText(/Raw evidence files/i)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /^casandra-results\.zip ZIP .* Download$/ })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(credential.accessToken);
  });

  it("labels only primary formats that are actually available", () => {
    render(DownloadsPanel, { props: { job: { artifacts: [
      { artifact_id: "csv", name: "casandra-results.csv", role: "results", format: "csv", scope: "all_features", size_bytes: 90 },
    ] }, credential } });
    const note = screen.getByText(/Feature and sequence files/i).closest(".download-format-note");
    expect(within(note).getByText("CSV")).toBeInTheDocument();
    expect(within(note).queryByText("JSON")).not.toBeInTheDocument();
    expect(within(note).queryByText("FASTA")).not.toBeInTheDocument();
  });

  it("downloads the same FASTA, CSV, and JSON controls for a completed built-in run", async () => {
    const fetch = vi.fn(exampleFetch());
    vi.stubGlobal("fetch", fetch);
    const downloads = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() {
      downloads.push({ href: this.href, filename: this.download, connected: this.isConnected });
    });
    const completed = exampleJob("annotate_cas_genes");
    render(DownloadsPanel, { props: { job: completed } });

    const names = ["casandra-results.json", "casandra-results.csv", "all-proteins.faa"];
    const actions = [/^JSON All reported features .* Download$/, /^CSV All reported features .* Download$/, /^FASTA All submitted proteins .* Download$/];
    for (const [i, name] of actions.entries()) {
      await fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(downloads).toHaveLength(i + 1));
      const artifact = completed.artifacts.find(a => a.name === names[i]);
      expect(fetch.mock.calls[i][0]).toContain(artifact.bundled_path + "?v=" + artifact.sha256);
      expect(downloads[i]).toEqual({ href: expect.stringMatching(/^blob:/), filename: names[i], connected: true });
    }
    vi.unstubAllGlobals();
  });
});
