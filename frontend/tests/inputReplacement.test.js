import { fireEvent, render, screen, waitFor } from "@testing-library/vue";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../src/api.js";
import AnalysisForm from "../src/components/submission/AnalysisForm.vue";
import { exampleFetch } from "./exampleFixtures.js";

const text = ">first\nACGT\n";
const other = ">second\nACGTACGT\n";
const input = () => screen.getByRole("textbox");
const run = () => screen.getByRole("button", { name: "Run analysis" });
const choose = (...files) => fireEvent.change(screen.getByLabelText("Choose FASTA"), { target: { files } });
const file = (name, value) => ({ name, size: 12, text: () => value });
function deferred() {
  let finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  return { wait, finish };
}

function setup(limits = {}) {
  const view = render(AnalysisForm, {
    props: { service: { state: "online" }, limits: { maxRequestBytes: 1200, maxHeaderCharacters: 200, ...limits } },
  });
  const submit = vi.spyOn(api, "submit").mockResolvedValue({
    job: { job_id: "a".repeat(32), status: "queued" }, access_token: "Z".repeat(43),
  });
  return { view, submit };
}

afterEach(() => vi.unstubAllGlobals());

describe("input replacement", () => {
  it.each(["larger", "unreadable", "several"])("blocks stale input after a %s replacement", async (why) => {
    const { submit } = setup();
    await choose(file("a.fna", text));
    await waitFor(() => expect(input()).toHaveValue(text));
    const replacement = why === "larger" ? [{ name: "b.fna", size: 1300 }]
      : why === "unreadable" ? [{ name: "b.fna", size: 2, text: async () => { throw Error("cannot read"); } }]
        : [file("one", text), file("two", other)];
    await choose(...replacement);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(run()).toBeDisabled();
    expect(screen.queryByText("Ready")).toBeNull();
    await fireEvent.submit(run().closest("form"));
    expect(submit).not.toHaveBeenCalled();
    await fireEvent.update(input(), other);
    expect(screen.queryByRole("alert")).toBeNull();
    await fireEvent.click(run());
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ sequence: other, filename: "input.fna" }));
  });

  it("can deliberately restore the earlier draft after a failed replacement", async () => {
    setup();
    await choose(file("old.fna", text));
    await choose({ name: "large.fna", size: 1400 });
    expect(screen.getByRole("alert")).toHaveTextContent(/1.2 KiB/);
    await fireEvent.click(screen.getByRole("button", { name: /use previous input/i }));
    expect(run()).toBeEnabled();
    expect(input()).toHaveValue(text);
    expect(screen.getByText("old.fna")).toBeVisible();
  });

  it.each(["file", "paste", "mode", "example"])("a later %s supersedes an unfinished file read", async (action) => {
    const { submit } = setup();
    const first = deferred();
    await fireEvent.update(input(), text);
    await choose(file("unfinished.fna", first.wait));
    expect(run()).toBeDisabled();
    await fireEvent.submit(run().closest("form"));
    expect(submit).not.toHaveBeenCalled();
    if (action === "file") await choose(file("other.fna", other));
    if (action === "paste") await fireEvent.update(input(), other);
    if (action === "mode") await fireEvent.click(screen.getByRole("radio", { name: /Annotate Cas genes/i }));
    if (action === "example") {
      vi.stubGlobal("fetch", vi.fn(exampleFetch()));
      await fireEvent.click(screen.getByRole("button", { name: /Test example for Complete genome/ }));
    }
    await flushPromises();
    first.finish(">late\nAGTC\n");
    await flushPromises();
    if (action === "example") await waitFor(() => expect(input().value).toContain("NC_002737"));
    else expect(input()).toHaveValue(action === "mode" ? "" : other);
    expect(submit).not.toHaveBeenCalled();
  });

  it("preserves separate drafts when the same letters are valid for both alphabets", async () => {
    setup();
    await fireEvent.update(input(), text);
    await fireEvent.click(screen.getByRole("radio", { name: /Annotate Cas genes/i }));
    expect(input()).toHaveValue("");
    expect(run()).toBeDisabled();
    await fireEvent.update(input(), other);
    await fireEvent.click(screen.getByRole("radio", { name: /Complete genome/i }));
    expect(input()).toHaveValue(text);
    await fireEvent.click(screen.getByRole("radio", { name: /Annotate Cas genes/i }));
    expect(input()).toHaveValue(other);
  });

  it("ignores an old example that finishes after newer input", async () => {
    const first = deferred();
    vi.stubGlobal("fetch", vi.fn(() => first.wait));
    setup();
    await fireEvent.click(screen.getByRole("button", { name: /Test example for Complete genome/ }));
    await fireEvent.update(input(), other);
    first.finish({ ok: true, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
    await flushPromises();
    expect(input()).toHaveValue(other);
    expect(run()).toBeEnabled();
  });

  it.each([{ maxProteinRecords: 1 }, { maxHeaderCharacters: 2 }, { maxRequestBytes: 2 }])(
    "can open static examples under restrictive live limits %j", async (limit) => {
      vi.stubGlobal("fetch", vi.fn(exampleFetch()));
      const { view, submit } = setup(limit);
      await fireEvent.click(screen.getByRole("radio", { name: /Annotate Cas genes/i }));
      await fireEvent.click(screen.getByRole("button", { name: /Test example for Annotate Cas genes/ }));
      const saved = await screen.findByRole("button", { name: "View saved result" });
      expect(saved).toBeEnabled();
      expect(screen.getByRole("button", { name: "Run on server" })).toBeDisabled();
      await fireEvent.click(saved);
      await waitFor(() => expect(view.emitted()["example-completed"]).toHaveLength(1));
      expect(submit).not.toHaveBeenCalled();
    },
  );
});
