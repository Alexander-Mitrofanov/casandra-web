import { fireEvent, render, screen, waitFor } from "@testing-library/vue";
import { describe, expect, it, vi } from "vitest";

import { api } from "../src/api.js";
import AnalysisForm from "../src/components/submission/AnalysisForm.vue";
import { inspectFasta } from "../src/fasta.js";
import { submissionBytes } from "../src/submission.js";
import { formatDuration } from "../src/utils/formatting.js";

describe("form and backend input agreement", () => {
  it.each(["nucleotide", "protein"])("rejects a mixed unlabelled and labelled %s input", sequenceType => {
    const view = inspectFasta("ACGT\n>two\nACGT\n", { sequenceType });
    expect(view.valid).toBe(false);
    expect(view.errors[0]).toMatch(/first record/i);
  });

  it("counts Unicode code points in descriptions and treats only CR and LF as record boundaries", () => {
    const label = "a " + "🧪".repeat(198);
    expect(inspectFasta(">" + label + "\rACGT").valid).toBe(true);
    expect(inspectFasta(">" + label + "a\nACGT").valid).toBe(false);
    expect(inspectFasta(">a\nAC\u2002GT\r>b\r\nG\u0085T").baseCount).toBe(6);
    expect(inspectFasta(">a\nAC\u2028>b\nTT").valid).toBe(false);
    expect(inspectFasta(">a\nAC\ufeffGT").valid).toBe(false);
  });

  it("does not render a separate error for every line of a malformed file", () => {
    const view = inspectFasta(">x\n" + "123456789\n".repeat(20_000));
    expect(view.valid).toBe(false);
    expect(view.errors.length).toBeLessThanOrEqual(10);
  });

  it("preserves stop handling across line boundaries in count-only mode", () => {
    const mode = { sequenceType: "protein", keepSequence: false };
    const counted = inspectFasta(">x\nMAA\n*  \n", mode);
    expect(counted.valid).toBe(true);
    expect(counted.baseCount).toBe(3);
    expect(counted.records[0].sequence).toBeUndefined();
    for (const value of ["*", "AA*\nB", "AA**", "MA\n*\n*"]) {
      expect(inspectFasta(">x\n" + value, mode).valid).toBe(false);
    }
  });

  it("computes exact wire length including quotes, line endings, UTF-8 and split surrogate pairs", () => {
    for (const sequence of ["", "A", "A".repeat(65535) + "🔎\r\n", "a\\b\n\t\t🎛️".repeat(28000),
      "\ud800\r\n\u0001", "\u2007 \t \r\n\"\\\u0000".repeat(6000)]) {
      const payload = { sequence, filename: "café.fa", include_crispr_arrays: false };
      expect(submissionBytes(payload)).toBe(new TextEncoder().encode(JSON.stringify(payload)).length);
    }
  });

  it("presents a read-only preview and submits every original character of a large file", async () => {
    const sequence = ">large\n" + "acgt".repeat(550_000) + "\n";
    render(AnalysisForm, { props: { service: { state: "online" }, limits: { maxRequestBytes: 3_000_000 } } });
    const submit = vi.spyOn(api, "submit").mockResolvedValue({
      job: { job_id: "a".repeat(32), status: "queued" }, access_token: "Z".repeat(43),
    });
    const file = new File([sequence], "big.fna");
    await fireEvent.change(screen.getByLabelText("Choose FASTA"), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveAttribute("readonly"));
    expect(screen.getByRole("textbox").value.length).toBeLessThan(10_000);
    expect(screen.getByText(/read-only preview/i)).toHaveTextContent("full file");
    await fireEvent.click(screen.getByRole("button", { name: "Run analysis" }));
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0].sequence === sequence).toBe(true);
    await fireEvent.click(screen.getByRole("button", { name: "Clear file" }));
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(screen.getByRole("textbox")).not.toHaveAttribute("readonly");
  });

  it("rejects malformed UTF-8 and oversized file names before submission", async () => {
    render(AnalysisForm, { props: { service: { state: "online" }, limits: {} } });
    for (const file of [new File([new Uint8Array([62, 65, 32, 255, 10, 65])], "a.fna"),
      new File([">a\nACGT"], "x".repeat(256))]) {
      await fireEvent.change(screen.getByLabelText("Choose FASTA"), { target: { files: [file] } });
      expect(await screen.findByRole("alert")).toBeVisible();
      expect(screen.getByRole("button", { name: "Run analysis" })).toBeDisabled();
    }
  });

  it("avoids a duration ending in 60 seconds and a made-up zero for missing time", () => {
    expect(formatDuration(119.99)).toBe("2 min 0 s");
    expect(formatDuration(59.63)).toBe("1 min 0 s");
    expect(formatDuration(10.3)).toBe("10 s");
    expect(formatDuration(null)).toBe("—");
  });
});
