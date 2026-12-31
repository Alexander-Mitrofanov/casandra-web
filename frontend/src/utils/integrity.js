export async function verifyBytes(bytes, sha256, message) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Open this page over HTTPS to check the file before use.");
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
  if (hex !== sha256) throw new Error(message);
}

export async function verifyArtifact(blob, artifact) {
  if (!Number.isSafeInteger(artifact?.size_bytes) || artifact.size_bytes < 0 ||
      typeof artifact.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(artifact.sha256)) {
    throw new Error("The file size or checksum is missing or invalid. Reload this job before downloading.");
  }
  if (blob.size !== artifact.size_bytes) {
    throw new Error("The file size does not match the result record. Try downloading it again.");
  }
  await verifyBytes(await blob.arrayBuffer(), artifact.sha256, "The file checksum does not match the result record.");
}
