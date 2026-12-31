import { render, screen, fireEvent, waitFor } from "@testing-library/vue";
import { defineComponent } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, createApiClient } from "../src/api.js";
import { release, matchesRelease } from "../src/release.js";
import { useServiceConfig } from "../src/composables/useServiceConfig.js";
import AnalysisForm from "../src/components/submission/AnalysisForm.vue";
import { exampleFetch } from "./exampleFixtures.js";

import ok from "./public-api/health.json";
import config from "./public-api/config.json";
import identity from "./public-api/version.json";

const Harness = defineComponent({
  props: { client: Object },
  setup({ client }) { return useServiceConfig(client); },
  template: "<div>{{ service.state }} {{ service.releaseIssue }}</div>",
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function load(overrides = {}) {
  const values = { config, health: ok, version: identity, ...overrides };
  const fetch = vi.fn(async (url, opts) => {
    const name = url.split("/").pop();
    if (typeof values[name] === "function") return values[name](opts);
    return { status: 200, ok: true, json: async () => values[name] };
  });
  const client = createApiClient(release.api_origin + "/", fetch);
  expect(client.publication).toBe(true);
  render(Harness, { props: { client } });
  return fetch;
}

describe("publication release", () => {
  it("keeps local preview limits aligned with the evaluated settings before a service reply", () => {
    const client = {
      publication: true, health: () => new Promise(() => {}), config: () => new Promise(() => {}),
      version: () => new Promise(() => {}),
    };
    let state;
    const harness = defineComponent({
      setup() { state = useServiceConfig(client); return () => null; },
    });
    render(harness);
    expect(state.service.value.state).toBe("checking");
    expect(state.limits.value).toMatchObject({
      maxBases: config.max_total_bases, maxRecordBases: config.max_record_bases, maxRecords: config.max_records,
      maxResidues: config.max_total_residues, maxRecordResidues: config.max_record_residues,
      maxProteinRecords: config.max_protein_records, maxRequestBytes: config.max_protein_request_bytes,
      maxCasOnlyRequestBytes: config.max_cas_only_request_bytes, maxCasOnlyBases: config.max_cas_only_total_bases,
      maxCasOnlyRecords: config.max_cas_only_records, maxCasOnlyRecordBases: config.max_cas_only_record_bases,
      maxArrayRequestBytes: config.max_array_request_bytes, maxArrayBases: config.max_array_total_bases,
      maxArrayRecords: config.max_array_records, maxArrayRecordBases: config.max_array_record_bases,
      maxHeaderCharacters: config.max_header_characters,
    });
  });

  it("only accepts the full version, web release and model", async () => {
    const fetch = load();
    expect(await screen.findByText("online")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [field, v] of Object.entries(identity)) {
      expect(matchesRelease({ ...identity, [field]: "changed" }), field).toBe(false);
      if (field === "casandra_model") {
        for (const key of Object.keys(v)) {
          expect(matchesRelease({ ...identity, casandra_model: { ...v, [key]: null } }), key).toBe(false);
        }
      }
    }
  });

  it.each([
    { version: null }, { version: { ...identity, casandra_program_version: "old" } },
    { version: { ...identity, casandra_model: { ...identity.casandra_model, bundle_manifest_sha256: "a".repeat(64) } } },
    { health: { ...ok, worker: "stale" } }, { health: { ...ok, version: "older" } },
    { config: { ...config, api_version: "1.1.0" } }, { config: { ...config, analysis_modes: ["complete_genome"] } },
  ])("holds uploads on a mismatch %#", async fields => {
    load(fields);
    expect(await screen.findByText(/^degraded .+/)).toBeInTheDocument();
  });

  it.each([
    { casandra_is_authoritative: false },
    { array_overlay_changes_cas_calls: true },
    { max_protein_residues: 333 },
    { max_array_records: config.max_array_records + 1 },
    { max_cas_only_request_bytes: 4096 },
    { max_total_bases: 1024 },
    { max_protein_records: undefined },
    { retention_seconds: undefined },
    { input_policies: undefined },
    { input_policies: {
      ...config.input_policies, with_crispr_arrays: {
        ...config.input_policies.with_crispr_arrays, when: { include_crispr_arrays: false },
      },
    } },
  ])("holds uploads on missing or conflicting public input settings %#", async fields => {
    const changed = JSON.parse(JSON.stringify({ ...config, ...fields }));
    load({ config: changed });
    expect(await screen.findByText(/^degraded .+/)).toBeInTheDocument();
  });

  it("accepts a coherent update to input limits", async () => {
    const limits = JSON.parse(JSON.stringify(config));
    limits.input_policies.with_crispr_arrays.max_records = limits.max_array_records = 15;
    limits.max_record_residues = limits.max_protein_residues = 1234;
    load({ config: limits });
    expect(await screen.findByText("online")).toBeInTheDocument();
  });

  it("spends at most one bounded retry on an unresponsive public version", async () => {
    vi.useFakeTimers();
    const fetch = load({ version: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(7_100);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/version"))).toHaveLength(2);
    expect(screen.getByText("checking")).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(screen.getByText("offline")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it.each([null, { ...identity, web_release_id: "changed" }, identity])(
    "verifies the live version again before a POST and never before opening a saved result %#", async current => {
      vi.stubGlobal("fetch", vi.fn(exampleFetch()));
      const prev = api.publication;
      api.publication = true;
      const check = vi.spyOn(api, "version").mockResolvedValue(current);
      const submit = vi.spyOn(api, "submit").mockResolvedValue({
        job: { job_id: "b".repeat(32), status: "queued" }, access_token: "Z".repeat(43),
      });
      try {
        const view = render(AnalysisForm, { props: { service: { state: "online" }, limits: { maxHeaderCharacters: 200 } } });
        await fireEvent.click(screen.getByRole("radio", { name: /Annotate Cas genes/i }));
        await fireEvent.click(screen.getByRole("button", { name: /Test example for Annotate Cas genes/ }));
        await fireEvent.click(await screen.findByRole("button", { name: "View saved result" }));
        await waitFor(() => expect(view.emitted()["example-completed"]).toHaveLength(1));
        expect(check).not.toHaveBeenCalled();
        await fireEvent.click(screen.getByRole("button", { name: "Run on server" }));
        if (current === identity) await waitFor(() => expect(submit).toHaveBeenCalledOnce());
        else {
          expect(await screen.findByRole("alert")).toHaveTextContent("No sequence was sent");
          expect(submit).not.toHaveBeenCalled();
          expect(view.emitted()["recheck"]).toHaveLength(1);
        }
        expect(check).toHaveBeenCalledOnce();
      } finally {
        api.publication = prev;
      }
    },
  );
});
