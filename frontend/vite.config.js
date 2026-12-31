import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, loadEnv } from "vite";
import vue from "@vitejs/plugin-vue";

function normalizeBase(value) {
  const trimmed = String(value || "/").trim();
  if (!trimmed || trimmed === "/") return "/";
  return `/${trimmed.replace(/^\/+|\/+$/g, "")}/`;
}

function apiOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("VITE_API_BASE_URL must be a valid URL origin.");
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
    throw new Error("VITE_API_BASE_URL must be an exact HTTPS origin (HTTP is accepted only for localhost).");
  }
  return parsed.origin;
}

function treeFiles(root, folder = "") {
  const paths = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = folder ? folder + "/" + entry.name : entry.name;
    if (entry.isDirectory()) paths.push(...treeFiles(root, path));
    else if (entry.isFile()) paths.push(path);
    else throw new Error("Publication builds require regular files.");
  }
  return paths;
}

function treeDigest(root, names) {
  const digest = createHash("sha256");
  for (const path of names.sort()) {
    const hash = createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
    digest.update(hash + "  " + path + "\n");
  }
  return digest.digest("hex");
}

function sourceDigest() {
  const root = process.cwd();
  return treeDigest(root, ["package.json", "package-lock.json", "vite.config.js", "release.json",
    "index.html", ...treeFiles(root, "src"), ...treeFiles(root, "public")]);
}

function publicationFiles(source, release) {
  const before = sourceDigest();
  return {
    name: "casandra-publication-release",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "release.json", source });
    },
    writeBundle(options) {
      if (before !== sourceDigest()) throw new Error("Publication sources changed during the build.");
      const outputs = treeFiles(options.dir).filter(path => path !== "site-build.json");
      const record = {
        site_version: release.site_version,
        source_sha256: before,
        output_sha256: treeDigest(options.dir, outputs),
      };
      writeFileSync(join(options.dir, "site-build.json"), JSON.stringify(record, null, 2) + "\n");
    },
    transformIndexHtml() {
      return [{
        tag: "meta",
        attrs: { name: "casandra-site-version", content: release.site_version },
        injectTo: "head",
      }];
    },
  };
}

function contentSecurityPolicy(command, origin) {
  if (command !== "build") return null;
  const connectSources = origin ? `'self' ${origin}` : "'self'";
  const policy = [
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "script-src 'self'",
    "script-src-attr 'none'",
    "style-src 'self'",
    "style-src-attr 'none'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connectSources}`,
    "media-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'self'",
    "form-action 'none'",
    "upgrade-insecure-requests",
  ].join("; ");

  return {
    name: "casandra-content-security-policy",
    enforce: "post",
    transformIndexHtml() {
      return [{
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: policy },
        injectTo: "head-prepend",
      }];
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const source = readFileSync(new URL("./release.json", import.meta.url), "utf8");
  const release = JSON.parse(source);
  const pinned = mode === "publication";
  const target = process.env.VITE_API_BASE_URL || env.VITE_API_BASE_URL;
  const path = process.env.VITE_BASE_PATH || env.VITE_BASE_PATH;
  const origin = apiOrigin(target || (pinned ? release.api_origin : ""));
  const base = normalizeBase(path || (pinned ? release.base_path : "/"));
  if (pinned && (origin !== release.api_origin || base !== release.base_path)) {
    throw new Error("Publication API origin or site path differs from release.json.");
  }
  const csp = contentSecurityPolicy(command, origin);
  return {
    base,
    // Use the canonical value in both fetch URLs and the generated CSP.
    define: { "import.meta.env.VITE_API_BASE_URL": JSON.stringify(origin) },
    plugins: [vue(), ...(pinned ? [publicationFiles(source, release)] : []), ...(csp ? [csp] : [])],
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: "./tests/setup.js",
      css: true,
    },
  };
});
