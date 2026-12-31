import { fireEvent, render, screen, waitFor } from "@testing-library/vue";
import { defineComponent } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api.js";
import ExampleNote from "../src/components/shell/ExampleNote.vue";
import ReadingGuide from "../src/components/shell/ReadingGuide.vue";
import JobProgress from "../src/components/jobs/JobProgress.vue";
import AnalysisForm from "../src/components/submission/AnalysisForm.vue";
import { HEALTH_TIMEOUT_MS, useServiceConfig } from "../src/composables/useServiceConfig.js";
import { inputAsset, loadExampleJob } from "../src/examples.js";
import { exampleFetch, exampleJob } from "./exampleFixtures.js";

const Harness = defineComponent({
  props: { client: Object },
  setup(props) { return useServiceConfig(props.client); },
  template: '<button @click="refresh">{{ service.state }}</button>',
});
const saved = exampleJob("annotate_cas_genes");
const service = { state: "online", casandraVersion: saved.summary.provenance.casandra_program_version,
  manifest: saved.summary.provenance.casandra_manifest_sha256 };
const credential = { jobId: "a".repeat(32), accessToken: "a".repeat(43), expiresAt: null };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("publication checks", () => {
  it("uses a second-level input check and spoken example name that includes the visible text", () => {
    render(AnalysisForm, { props: { service, limits: { maxHeaderCharacters: 200 }, hasActiveJob: false } });
    expect(screen.getByRole("heading", { name: "Input check", level: 2 })).toBeVisible();
    const button = screen.getByRole("button", { name: "Test example for Complete genome" });
    expect(button.getAttribute("aria-label")).toContain(button.textContent.trim());
  });

  it("identifies each example download by its visible format and the mode", () => {
    render(ReadingGuide, { props: { service: { retentionSeconds: 86400 } } });
    const files = [...document.querySelectorAll(".tutorial-mode .example-download")];
    expect(new Set(files.map(x => x.getAttribute("aria-label"))).size).toBe(4);
    for (const link of files) {
      expect(link.getAttribute("aria-label")).toContain(link.textContent.trim());
      expect(link).toHaveAccessibleName(/^Download (DNA|Protein) FASTA for .+/);
    }
  });

  it("bounds status requests, allows manual recovery and ignores late responses", async () => {
    vi.useFakeTimers();
    let finish;
    const client = {
      health: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({status:"ok"}),
      config: vi.fn().mockResolvedValue({api_version:"1.2.0"}),
    };
    render(Harness, {props:{client}});
    const button = screen.getByRole("button");
    expect(button).toHaveTextContent("checking");
    await vi.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS + 1);
    expect(button).toHaveTextContent("offline");
    expect(client.health.mock.calls[0][0].signal.aborted).toBe(true);
    await fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(1);
    expect(button).toHaveTextContent("online");
    finish({status:"degraded"});
    await vi.advanceTimersByTimeAsync(1);
    expect(button).toHaveTextContent("online");
  });

  it("does not mistake an unknown health response for a healthy server", async () => {
    render(Harness, { props: { client: { health: async () => ({}), config: async () => ({}) } } });
    expect(await screen.findByText("degraded")).toBeInTheDocument();
  });

  it("reports matching, unknown and changed capture provenance", async () => {
    const view = render(ExampleNote, {props:{job:saved,service}});
    expect(screen.getByText(/checksum match/)).toBeInTheDocument();
    await view.rerender({service:{}});
    expect(screen.getByText(/could not be verified/)).toBeInTheDocument();
    for (const change of [{manifest:"other"},{casandraVersion:"other"}]) {
      await view.rerender({service:{...service,...change}});
      expect(screen.getByText(/model differs/)).toBeInTheDocument();
    }
  });

  it("shows a deployment warning even when the program and model match the example", () => {
    const releaseIssue = "The live web deployment differs from the release evaluated for this site.";
    render(ExampleNote, { props: { job: saved, service: { ...service, releaseIssue } } });
    const panel = screen.getByRole("complementary", { name: "Saved example provenance" });
    expect(panel).toHaveTextContent(releaseIssue);
    expect(panel).toHaveTextContent("New uploads are paused");
    expect(panel).not.toHaveTextContent("model checksum match");
    expect(panel).toHaveTextContent("Saved example · CasAndra 0.3.0.dev5");
  });

  it("opens all public modes by ordinary links and verifies each input", async () => {
    const fetch = vi.fn(exampleFetch());
    vi.stubGlobal("fetch", fetch);
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(ReadingGuide,{props:{service:{retentionSeconds:86400}}});
    const links = [...document.querySelectorAll("a.example-title")].map(e=>e.getAttribute("href"));
    const input = document.querySelectorAll(".example-download");
    expect(links).toHaveLength(4);
    expect(input).toHaveLength(4);
    for (const [i,url] of links.entries()) {
      const mode=url.split("=")[1];
      await fireEvent.click(input[i]);
      await waitFor(() => expect(save).toHaveBeenCalledTimes(i + 1));
      expect(fetch.mock.calls[i][0]).toBe(inputAsset(mode));
      expect(exampleJob(mode).summary.provenance.casandra_program_version).toBe("0.3.0.dev5");
    }
    expect(screen.getByText(/24 hours after/)).toBeInTheDocument();
  });

  it.each(["constructor","toString","__proto__","../unknown"])("rejects unknown mode %s before an asset request", async mode => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch",fetch);
    await expect(loadExampleJob(mode)).rejects.toThrow("no example");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires a deliberate separate action to submit the public input", async () => {
    vi.stubGlobal("fetch",vi.fn(exampleFetch()));
    const submit = vi.spyOn(api,"submit").mockResolvedValue({job:{job_id:credential.jobId},access_token:credential.accessToken});
    const view=render(AnalysisForm, {props:{service,limits:{maxHeaderCharacters:200},hasActiveJob:false}});
    await fireEvent.click(screen.getByRole("radio",{name:/Annotate Cas genes/i}));
    await fireEvent.click(screen.getByRole("button",{name:"Test example for Annotate Cas genes"}));
    await fireEvent.click(await screen.findByRole("button",{name:"View saved result"}));
    await waitFor(()=>expect(view.emitted()["example-completed"]).toHaveLength(1));
    expect(submit).not.toHaveBeenCalled();
    await view.rerender({service:{state:"offline"}});
    expect(screen.getByRole("button",{name:"Run on server"})).toBeDisabled();
    await view.rerender({service});
    await fireEvent.click(screen.getByRole("button",{name:"Run on server"}));
    await waitFor(()=>expect(view.emitted()["submitted"]).toHaveLength(1));
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0]).toMatchObject({analysis_mode:"annotate_cas_genes",include_crispr_arrays:false});
  });

  it("shows a known server expiry in a time element without converting it to local time", () => {
    const expires_at="2026-12-30T12:15:00Z";
    render(JobProgress,{props:{credential,job:{status:"completed",phase:"completed",expires_at}}});
    expect(document.querySelector("time")).toHaveAttribute("datetime",expires_at);
    expect(document.querySelector("time")).toHaveTextContent("12:15:00 GMT");
  });
});
