import { withDeadline } from "./utils/deadline.js";
import { release } from "./release.js";

export const API_PREFIX = "/casandra/api/v1";
const DEFAULT_API_BASE = String(import.meta.env.VITE_API_BASE_URL || "").trim();
const PRIVATE_REQUEST_POLICY = Object.freeze({
  cache: "no-store",
  credentials: "omit",
  redirect: "error",
  referrerPolicy: "no-referrer",
});

export class ApiError extends Error {
  constructor(message, status = 0, code = "request_failed") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function normalizeApiBase(value) {
  const raw = String(value || "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ApiError("The analysis API address is not a valid URL.", 0, "invalid_api_base");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (
    (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:"))
    || parsed.username
    || parsed.password
    || parsed.pathname !== "/"
    || parsed.search
    || parsed.hash
  ) {
    throw new ApiError("The analysis API must be an exact HTTPS origin.", 0, "insecure_api_base");
  }
  return parsed.origin;
}

function endpoint(baseUrl, path) {
  const base = normalizeApiBase(baseUrl);
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${API_PREFIX}${suffix}`;
}

async function parseJson(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Preserve a controlled error rather than exposing a parser detail.
  }
  if (!response.ok) {
    const detail = payload?.detail;
    const message = typeof detail === "string" ? detail : detail?.message;
    const error = new ApiError(
      message || payload?.message || `The analysis service returned status ${response.status}.`,
      response.status,
      detail?.code || payload?.code,
    );
    if (response.status === 503 && typeof detail === "string") {
      error.capacityRejection = /^The analysis service (is low on free (storage|filesystem entries)|has reached its retained-(job|input) limit)$/.test(detail);
    }
    const wait = response.headers?.get?.("Retry-After");
    if ([429, 503].includes(error.status) && /^\d{1,7}$/.test(wait || "")) {
      error.retrySeconds = Number(wait);
    }
    throw error;
  }
  return payload;
}

// Only selected startup metadata may repeat a stalled public GET. The caller
// owns the shared 15 s deadline. A received response, even an error or a
// response with a slow body, ends the opportunity to retry.
export const STARTUP_STALL_MS = 7_000;

async function readStatus(request, path, { signal, startupDeadline } = {}) {
  const send = (s) => request(path, {
    ...PRIVATE_REQUEST_POLICY,
    headers: { Accept: "application/json" },
    signal: s,
  });
  if (!signal || !Number.isFinite(startupDeadline)) return parseJson(await send(signal));
  if (signal.aborted || performance.now() >= startupDeadline) throw new DOMException("Check ended", "AbortError");

  const first = new AbortController();
  const stalled = Symbol("stalled");
  let timer;
  let cancel;
  const wait = new Promise((resolve, reject) => {
    timer = window.setTimeout(() => resolve(stalled), STARTUP_STALL_MS);
    cancel = () => {
      window.clearTimeout(timer);
      first.abort();
      reject(new DOMException("Check ended", "AbortError"));
    };
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    const response = await Promise.race([send(first.signal), wait]);
    window.clearTimeout(timer);
    if (response !== stalled) return await parseJson(response);
    first.abort();
    if (signal.aborted || performance.now() >= startupDeadline) throw new DOMException("Check ended", "AbortError");
    return await parseJson(await send(signal));
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

function checkedConfig(config) {
  // Retain legacy aliases, but never silently substitute upload limits when
  // the endpoint returns HTML, an empty body or a malformed configuration.
  const positive = (v) => Number.isSafeInteger(v) && v > 0;
  const object = (v) => v && typeof v === "object" && !Array.isArray(v);
  const fields = ["max_request_bytes", "max_total_bases", "max_record_bases", "max_records"];
  const supplied = (o, k) => !(k in o) || positive(o[k]);
  const numeric = [
    ...fields, "max_sequence_bases", "max_total_residues", "max_sequence_residues",
    "max_record_residues", "max_protein_residues", "max_protein_records",
    "max_header_characters", "max_protein_request_bytes", "retention_seconds",
    "max_artifact_bytes", "max_archive_bytes",
    "max_cas_only_request_bytes", "max_cas_only_total_bases", "max_cas_only_records",
    "max_cas_only_record_bases", "max_array_request_bytes", "max_array_total_bases",
    "max_array_records", "max_array_record_bases",
  ];
  const policy = (p) => object(p) && fields.every((k) => positive(p[k]));
  if (
    !object(config) || typeof config.api_version !== "string" || !config.api_version.trim()
    || !positive(config.max_total_bases ?? config.max_sequence_bases)
    || !positive(config.max_records) || !positive(config.max_request_bytes)
    || !numeric.every((k) => supplied(config, k))
    || ("supports_admission_check" in config && typeof config.supports_admission_check !== "boolean")
    || ("input_policies" in config && (!policy(config.input_policies?.cas_only)
      || !policy(config.input_policies?.with_crispr_arrays)))
  ) {
    throw new ApiError("The service limits could not be verified.", 0, "invalid_configuration");
  }
  return config;
}

export function createApiClient(baseUrl = DEFAULT_API_BASE, fetchImpl = globalThis.fetch) {
  const origin = normalizeApiBase(baseUrl);
  const jobHeaders = (accessToken, extra = {}) => ({
    Accept: "application/json",
    Authorization: `Bearer ${accessToken}`,
    ...extra,
  });
  const request = (path, options) => fetchImpl(endpoint(origin, path), options);
  const download = (path, accept, accessToken, signal) => withDeadline(async attempt => {
    const response = await request(path, {
      ...PRIVATE_REQUEST_POLICY,
      headers: jobHeaders(accessToken, { Accept: accept }),
      signal: attempt,
    });
    if (!response.ok) return parseJson(response);
    return response.blob();
  }, 300_000, "The file transfer timed out. Try downloading it again.", signal);

  return {
    configured: true,
    explicitlyConfigured: Boolean(origin),
    publication: origin === release.api_origin,
    displayBase: origin || "same origin",

    async health(options) {
      return readStatus(request, "/health", options);
    },

    async admission({ signal } = {}) {
      return parseJson(await request("/admission", {
        ...PRIVATE_REQUEST_POLICY,
        headers: { Accept: "application/json" },
        signal,
      }));
    },

    async config(options) {
      return checkedConfig(await readStatus(request, "/config", options));
    },

    async version(options) {
      return readStatus(request, "/version", options);
    },

    async submit(payload, { signal } = {}) {
      return withDeadline(async attempt => parseJson(await request("/jobs", {
        ...PRIVATE_REQUEST_POLICY,
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: attempt,
      })), 300_000, "Submission confirmation timed out.", signal);
    },

    async getJob(jobId, accessToken, { signal } = {}) {
      return parseJson(await request(`/jobs/${encodeURIComponent(jobId)}`, {
        ...PRIVATE_REQUEST_POLICY,
        headers: jobHeaders(accessToken),
        signal,
      }));
    },

    async cancelJob(jobId, accessToken, { signal } = {}) {
      return parseJson(await request(`/jobs/${encodeURIComponent(jobId)}`, {
        ...PRIVATE_REQUEST_POLICY,
        method: "DELETE",
        headers: jobHeaders(accessToken),
        signal,
      }));
    },

    async downloadArtifact(jobId, artifactId, accessToken, { signal } = {}) {
      return download(`/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(artifactId)}`,
        "application/octet-stream", accessToken, signal);
    },

    async downloadBundle(jobId, accessToken, { signal } = {}) {
      return download(`/jobs/${encodeURIComponent(jobId)}/result`, "application/zip, application/octet-stream", accessToken, signal);
    },
  };
}

export const api = createApiClient();
