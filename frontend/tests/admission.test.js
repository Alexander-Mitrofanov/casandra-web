import { fireEvent, render, screen, waitFor } from "@testing-library/vue";
import { defineComponent } from "vue";
import { describe, expect, it, vi } from "vitest";
import { api, createApiClient } from "../src/api.js";
import { useServiceConfig } from "../src/composables/useServiceConfig.js";
import AnalysisForm from "../src/components/submission/AnalysisForm.vue";

const Harness = defineComponent({
  props: { client: Object },
  setup(props) { return useServiceConfig(props.client); },
  template: '<span>{{ service.state }}</span>',
});

function client(flag, status) {
  return {
    health: async () => ({status: "ok"}),
    config: async () => ({supports_admission_check:flag}),
    admission: vi.fn().mockResolvedValue({status}),
  };
}

async function start() {
  const view = render(AnalysisForm, {props:{service:{state:"online",supportsAdmission:true},limits:{maxHeaderCharacters:200}}});
  await fireEvent.click(screen.getByRole("radio",{name:/Annotate Cas genes/i}));
  const textbox=screen.getByRole("textbox",{name:/Protein FASTA/i});
  await fireEvent.update(textbox,">fixture\nMKTWACDEFGHIKLMNPQRSTVWY\n");
  await fireEvent.click(screen.getByRole("button",{name:"Run analysis"}));
  return {view,textbox};
}

describe("optional admission preflight", () => {
  it.each([[true,"available","online"],[true,"busy","busy"],[true,"degraded","degraded"],[true,"mystery","degraded"],[false,"busy","online"],["true","busy","online"],[undefined,"busy","online"]])("handles %s %s as %s", async (flag,status,state) => {
    const backend=client(flag,status);
    render(Harness,{props:{client:backend}});
    expect(await screen.findByText(state)).toBeInTheDocument();
    expect(backend.admission).toHaveBeenCalledTimes(flag===true ? 1:0);
  });

  it("uses a read-only request with no input or authentication",async () => {
    const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({status:"available"})});
    const result=await createApiClient("",fetch).admission();
    const [url,opts]=fetch.mock.calls[0];
    expect(url).toBe("/casandra/api/v1/admission");
    expect(opts.cache).toBe("no-store");
    expect(opts.body).toBeUndefined();
    expect(opts.headers.Authorization).toBeUndefined();
    expect(result.status).toBe("available");
  });

  it.each([429,503])("retains a delay from HTTP %i with one attempt",async status=>{
    const f=vi.fn().mockResolvedValue({ok:false,status,json:async()=>({detail:"At capacity."}),headers:{get:()=> "900"}});
    await expect(createApiClient("",f).submit({})).rejects.toMatchObject({status,retrySeconds:900});
    expect(f).toHaveBeenCalledOnce();
    vi.spyOn(api,"admission").mockResolvedValue({status:"available"});
    const capacity = vi.fn().mockResolvedValue({
      ok: false, status, json: async () => ({ detail: "The analysis service is low on free storage" }),
      headers: { get: () => "900" },
    });
    const submit=vi.spyOn(api,"submit").mockImplementation(createApiClient("", capacity).submit);
    await start();
    expect(await screen.findByRole("alert")).toHaveTextContent(/900 seconds.*No automatic retry/);
    expect(submit).toHaveBeenCalledOnce();
  });

  it.each(["busy","degraded","other",null])("withholds upload on a %s response", async status=>{
    const check=vi.spyOn(api,"admission");
    if (status===null) check.mockRejectedValue(new Error("offline"));
    else check.mockResolvedValue({status});
    const submit=vi.spyOn(api,"submit");
    const {view}=await start();
    expect(await screen.findByRole("alert")).toHaveTextContent("No sequence was sent");
    expect(view.emitted()["recheck"]).toHaveLength(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("does not submit edited input after a delayed preflight",async()=>{
    let release;
    vi.spyOn(api,"admission").mockImplementation(()=>new Promise(resolve=>{ release=resolve; }));
    const submit=vi.spyOn(api,"submit");
    const {textbox}=await start();
    await fireEvent.update(textbox,">new\nMKTWACDEFGHIKLMNPQRSTVWY\n");
    release({status:"available"});
    expect(await screen.findByRole("alert")).toHaveTextContent("changed");
    expect(submit).not.toHaveBeenCalled();
  });

  it("can go ahead once on an available response",async()=>{
    vi.spyOn(api,"admission").mockResolvedValue({status:"available"});
    const submit=vi.spyOn(api,"submit").mockResolvedValue({job:{job_id:"a".repeat(32)},access_token:"x".repeat(43)});
    const {view}=await start();
    await waitFor(()=>expect(view.emitted()["submitted"]).toHaveLength(1));
    expect(submit).toHaveBeenCalledOnce();
  });
});

describe("submission confirmation", () => {
  it.each([
    ...[408, 500, 502, 503, 504].map(status => [
      "inconclusive HTTP " + status, async () => ({ ok: false, status, json: async () => null }),
    ]),
    ["lost connection", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["unreadable 202", async () => ({ ok: true, status: 202, json: async () => { throw new SyntaxError(); } })],
    ["missing credential", async () => ({ ok: true, status: 202, json: async () => ({ job: {} }) })],
    ["invalid credential", async () => ({
      ok: true, status: 202, json: async () => ({ job: { job_id: "bad" }, access_token: "unused" }),
    })],
  ])("warns once after %s without losing the selection", async (_reason, reply) => {
    const fetch = vi.fn(reply);
    vi.spyOn(api, "admission").mockResolvedValue({ status: "available" });
    vi.spyOn(api, "submit").mockImplementation(createApiClient("", fetch).submit);
    const { view, textbox } = await start();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We could not confirm submission.");
    expect(alert).toHaveTextContent("The server may have received this job.");
    expect(alert).toHaveTextContent("We did not retry. If you saved a job link");
    expect(alert).toHaveTextContent("Resubmitting can create a duplicate.");
    expect(alert).not.toHaveTextContent(/No sequence was sent|Failed to fetch|unused/);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1].method).toBe("POST");
    expect(textbox.value).toBe(JSON.parse(fetch.mock.calls[0][1].body).sequence);
    expect(screen.getByRole("radio", { name: /Annotate Cas genes/i })).toBeChecked();
    expect(view.emitted()["submitted"]).toBeUndefined();
  });

  it("preserves explicit server rejection details", async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: false, status: 422, json: async () => ({ detail: "Check the input." }),
    });
    vi.spyOn(api, "admission").mockResolvedValue({ status: "available" });
    vi.spyOn(api, "submit").mockImplementation(createApiClient("", fetch).submit);
    await start();
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Check the input[.]$/);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps a failed admission probe separate from a lost POST", async () => {
    vi.spyOn(api, "admission").mockRejectedValue(new TypeError("Failed to fetch"));
    const submit = vi.spyOn(api, "submit");
    await start();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No sequence was sent");
    expect(alert).not.toHaveTextContent("Resubmitting");
    expect(submit).not.toHaveBeenCalled();
  });

  it("leaves status and data fetch errors untouched", async () => {
    const issue = new TypeError("Offline");
    const client = createApiClient("", vi.fn().mockRejectedValue(issue));
    await expect(client.health()).rejects.toBe(issue);
    await expect(client.getJob("example", "fixture")).rejects.toBe(issue);
    await expect(client.downloadArtifact("example", "data", "fixture")).rejects.toBe(issue);
  });
});
