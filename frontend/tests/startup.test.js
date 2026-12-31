import { render } from "@testing-library/vue";
import { defineComponent } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiClient, STARTUP_STALL_MS } from "../src/api.js";
import { HEALTH_TIMEOUT_MS, useServiceConfig } from "../src/composables/useServiceConfig.js";

const good = {
  api_version: "1.2.0", max_request_bytes: 4096, max_records: 3, max_total_bases: 3600,
  max_protein_records: 10, max_total_residues: 900, max_protein_request_bytes: 1200,
  retention_seconds: 86400, max_header_characters: 100,
};
const identity = {
  casandra_model: { program_version: "0.3.0.dev5", bundle_manifest_sha256: "a".repeat(64) },
  web_release_id: "r1",
};
const ok = { status: "ok" };
const reply = (v, status = 200) => ({ status, ok: status < 400, json: async () => v });
const pending = () => new Promise(() => {});
const defer = () => {
  let finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  return { wait, finish };
};
function load(actions = {}) {
  const calls = { health: [], version: [], config: [], admission: [] };
  const defaults = { health: ok, config: good, version: identity, admission: { status: "available" } };
  const fetch = vi.fn(async (url, opts) => {
    const key = url.split("/").pop();
    expect(Object.keys(calls)).toContain(key);
    const i = calls[key].push(opts) - 1;
    const run = actions[key]?.[i];
    return run ? run(opts.signal) : reply(defaults[key]);
  });
  const api = createApiClient("", fetch);
  let live;
  const view = render(defineComponent({
    setup() { live = useServiceConfig(api); return live; },
    template: '<span>{{service.state}}</span>',
  }));
  return { ...view, ...live, calls, fetch };
}
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const total = HEALTH_TIMEOUT_MS;
const stall = STARTUP_STALL_MS;
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("public startup metadata", () => {
  it("uses a single private-policy GET per resource and advertises the limits supplied", async () => {
    const { service, limits, fetch, calls } = load();
    await advance();
    expect(service.value).toMatchObject({ state: "online", releaseId: "r1", manifest: "a".repeat(64) });
    expect(limits.value).toMatchObject({ maxBases: 3600, maxRequestBytes: 1200, maxHeaderCharacters: 100 });
    await advance(total * 3);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(calls.admission).toHaveLength(0);
    for (const [url, opts] of fetch.mock.calls) {
      expect(url).toMatch(/^\/casandra\/api\/v1\/(health|config|version)$/);
      expect(opts).toMatchObject({ cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      expect(opts.method || "GET").toBe("GET");
      expect(opts.body).toBeUndefined();
      expect(opts.headers.Authorization).toBeUndefined();
    }
  });

  it.each(["health", "config"])("retries only %s when no headers have arrived", async (name) => {
    const first = defer();
    const { service, limits, calls, fetch } = load({ [name]: [() => first.wait] });
    await advance(stall - 1);
    expect(service.value.state).toBe("checking");
    expect(fetch).toHaveBeenCalledTimes(3);
    await advance(2);
    expect(calls[name]).toHaveLength(2);
    expect(calls[name][0].signal.aborted).toBe(true);
    expect(calls[name][1].signal.aborted).toBe(false);
    expect(service.value.state).toBe("online");
    first.finish(reply(name === "health" ? { status: "degraded" } : { ...good, max_records: 9 }));
    await advance(3 * total);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(service.value.state).toBe("online");
    expect(limits.value.maxRecords).toBe(3);
  });

  it("settles on the original deadline, preserves manual recovery and ignores late replies", async () => {
    const late = defer();
    const { service, calls, fetch, refresh } = load({
      health: [pending, () => late.wait], config: [pending, pending], version: [pending],
    });
    await advance(total - 1);
    expect(service.value.state).toBe("checking");
    expect(fetch).toHaveBeenCalledTimes(5);
    await advance(1);
    expect(service.value.state).toBe("offline");
    for (const list of Object.values(calls)) for (const opts of list) expect(opts.signal.aborted).toBe(true);
    await advance(6 * total);
    expect(fetch).toHaveBeenCalledTimes(5);
    await refresh();
    await advance();
    expect(service.value.state).toBe("online");
    late.finish(reply({ status: "degraded" }));
    await advance();
    expect(service.value.state).toBe("online");
    expect(fetch).toHaveBeenCalledTimes(8);
  });

  it("aborts a real fetch-style rejection on cutoff without losing the new attempt", async () => {
    const waitForAbort = (signal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
    const { service, calls } = load({ health: [waitForAbort] });
    await advance(stall + 1);
    expect(service.value.state).toBe("online");
    expect(calls.health).toHaveLength(2);
  });

  it("does not convert the 15 s deadline into two sequential deadlines", async () => {
    const { service, calls } = load({ config: [pending, pending] });
    await advance(total);
    expect(service.value.state).toBe("offline");
    expect(calls.config).toHaveLength(2);
    await advance(2 * total);
    expect(calls.config).toHaveLength(2);
  });

  it.each([401, 429, 500, 503])("does not retry HTTP %i with delayed body", async (status) => {
    const body = defer();
    const { service, calls } = load({ health: [() => ({ status, ok: false, json: () => body.wait })] });
    await advance(stall + 2);
    expect(calls.health).toHaveLength(1);
    body.finish({ detail: "Read failed" });
    await advance(total);
    expect(service.value.state).toBe("offline");
    expect(calls.health).toHaveLength(1);
  });

  it("does not retry a completed transport failure or a cancelled sibling", async () => {
    const { service, fetch, calls } = load({
      health: [() => Promise.reject(new TypeError("Unavailable"))], config: [pending],
    });
    await advance(total);
    expect(service.value.state).toBe("offline");
    expect(calls.config[0].signal.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps a slow successful body under the original timeout without repeating it", async () => {
    const { service, calls } = load({ config: [() => ({ status: 200, ok: true, json: pending })] });
    await advance(total + 1);
    expect(calls.config).toHaveLength(1);
    expect(calls.config[0].signal.aborted).toBe(true);
    expect(service.value.state).toBe("offline");
  });

  it.each([null, [], {}, "text", { api_version: "1.2.0" },
    { ...good, max_total_bases: "1000" }, { ...good, max_records: 0 },
    { ...good, max_protein_request_bytes: -1 }, { ...good, input_policies: {} },
  ])("rejects a missing or invalid configuration %#", async (config) => {
    const { service, calls } = load({ config: [() => reply(config)] });
    await advance(total);
    expect(service.value.state).toBe("offline");
    expect(service.value.message).toMatch(/limits/);
    expect(calls.config).toHaveLength(1);
  });

  it("rejects HTML returned as HTTP 200 without enabling a fallback upload", async () => {
    const { service, calls } = load({ config: [() => ({ status: 200, ok: true, json: () => { throw new SyntaxError("HTML"); } })] });
    await advance(total);
    expect(service.value.state).toBe("offline");
    expect(calls.config).toHaveLength(1);
  });

  it("applies a legitimate legacy limits response without an admission request", async () => {
    const { max_total_bases, ...legacy } = good;
    const { service, calls, limits } = load({ config: [() => reply({ ...legacy, max_sequence_bases: max_total_bases })] });
    await advance();
    expect(service.value.state).toBe("online");
    expect(limits.value).toMatchObject({
      maxBases: max_total_bases, maxCasOnlyBases: max_total_bases, maxArrayBases: max_total_bases,
      maxArrayRecords: 3, maxArrayRequestBytes: 4096, maxResidues: 900,
    });
    expect(calls.admission).toHaveLength(0);
  });

  it("uses legacy aliases for the effective mode limits and keeps cautious array defaults", async () => {
    const config = {
      api_version: "1.1", max_request_bytes: 50_000_000, max_records: 300, max_sequence_bases: 4_000_000,
    };
    const { service, limits } = load({ config: [() => reply(config)] });
    await advance();
    expect(service.value.state).toBe("online");
    expect(limits.value).toMatchObject({
      maxCasOnlyBases: 4_000_000, maxResidues: 4_000_000, maxArrayBases: 2_000_000,
      maxArrayRecords: 20, maxArrayRequestBytes: 4_500_000,
    });
  });

  it.each([{ supports_admission_check: "false" }, { max_archive_bytes: 1.5 }, { max_artifact_bytes: -42 }])(
    "keeps the form unavailable on malformed policy flags or artifact limits %#", async (changes) => {
      const { service, calls } = load({ config: [() => reply({ ...good, ...changes })] });
      await advance();
      expect(service.value.state).toBe("offline");
      expect(calls.admission).toHaveLength(0);
    },
  );

  it("never waits on optional identity or links its timeout to availability", async () => {
    const v = defer();
    const { service, calls } = load({ version: [() => v.wait] });
    await advance();
    expect(service.value.state).toBe("online");
    expect(service.value.manifest).toBeUndefined();
    await advance(total + 1);
    expect(calls.version).toHaveLength(1);
    expect(calls.version[0].signal.aborted).toBe(true);
    v.finish(reply(identity));
    await advance();
    expect(service.value.state).toBe("online");
    expect(service.value.manifest).toBeUndefined();
  });

  it("late valid metadata can supply provenance within the deadline", async () => {
    const v = defer();
    const { service, calls } = load({ version: [() => v.wait] });
    await advance(stall + 1);
    expect(service.value.state).toBe("online");
    expect(service.value.manifest).toBeUndefined();
    v.finish(reply(identity));
    await advance(total);
    expect(calls.version).toHaveLength(1);
    expect(service.value).toMatchObject({ state: "online", releaseId: "r1", manifest: "a".repeat(64) });
  });

  it("a rejected version is optional and receives no retry", async () => {
    const { service, calls } = load({ version: [() => Promise.reject(new Error("No version"))] });
    await advance(total);
    expect(service.value.state).toBe("online");
    expect(calls.version).toHaveLength(1);
    expect(service.value.casandraVersion).toBeUndefined();
  });

  it("never combines an incomplete identity with an unrelated config version", async () => {
    const { service } = load({
      config: [() => reply({ ...good, casandra_program_version: "old" })],
      version: [() => reply({ casandra_bundle_manifest_sha256: "a".repeat(64) })],
    });
    await advance();
    expect(service.value.casandraVersion).toBe("old");
    expect(service.value.manifest).toBeUndefined();
  });

  it.each([
    { casandra_model: { program_version: "v1" }, casandra_bundle_manifest_sha256: "a".repeat(64) },
    { ...identity, casandra_program_version: "other", casandra_bundle_manifest_sha256: "a".repeat(64) },
    { ...identity, casandra_bundle_manifest_sha256: "b".repeat(64) },
    { casandra_program_version: "v1", casandra_bundle_manifest_sha256: "incomplete" },
    { casandra_program_version: true, casandra_bundle_manifest_sha256: "a".repeat(64) },
  ])("withholds the checksum for conflicting, mixed or invalid identities %#", async (version) => {
    const { service } = load({ version: [() => reply(version)] });
    await advance();
    expect(service.value.state).toBe("online");
    expect(service.value.manifest).toBeUndefined();
  });

  it("accepts a complete legacy identity pair", async () => {
    const version = { casandra_program_version: "v1", casandra_bundle_manifest_sha256: "b".repeat(64) };
    const { service } = load({ version: [() => reply(version)] });
    await advance();
    expect(service.value).toMatchObject({ state: "online", casandraVersion: "v1", manifest: "b".repeat(64) });
  });

  it("keeps unavailable status when health is degraded", async () => {
    const { service, calls } = load({ health: [() => reply({ status: "degraded" })] });
    await advance(total);
    expect(service.value.state).toBe("degraded");
    expect(calls.health).toHaveLength(1);
  });

  it("does not retry or bypass an inconclusive admission check", async () => {
    const { service, calls } = load({
      config: [() => reply({ ...good, supports_admission_check: true })], admission: [pending],
    });
    await advance(stall + 1);
    expect(service.value.state).toBe("checking");
    await advance(total);
    expect(service.value.state).toBe("offline");
    expect(calls.admission).toHaveLength(1);
  });

  it("a late version cannot override a capacity refusal", async () => {
    const v = defer();
    const { service, calls } = load({
      config: [() => reply({ ...good, supports_admission_check: true })],
      admission: [() => reply({ status: "busy" })], version: [() => v.wait],
    });
    await advance();
    expect(service.value.state).toBe("busy");
    v.finish(reply(identity));
    await advance(total);
    expect(service.value.state).toBe("busy");
    expect(service.value.releaseId).toBe("r1");
    expect(calls.admission).toHaveLength(1);
  });

  it("an old generation cannot restore a previous version or start a retry", async () => {
    const v = defer();
    const { service, refresh, calls, fetch } = load({ version: [() => v.wait], config: [pending] });
    await advance(100);
    await refresh();
    await advance(1);
    expect(calls.config[0].signal.aborted).toBe(true);
    v.finish(reply({ ...identity, web_release_id: "stale" }));
    await advance(3 * total);
    expect(service.value.releaseId).toBe("r1");
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it.each([100, STARTUP_STALL_MS + 1])("aborts pending attempts on unmount at %i ms", async (at) => {
    const { unmount, calls, fetch } = load({ health: [pending, pending], config: [pending, pending], version: [pending] });
    await advance(at);
    unmount();
    await advance(3 * total);
    for (const list of Object.values(calls)) for (const opts of list) expect(opts.signal.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(at < stall ? 3 : 5);
  });
});
