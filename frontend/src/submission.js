import { normalizeFastaInput } from "./fasta.js";

export function buildSubmission({ sequence, filename, analysisMode, geneMode, includeCrisprArrays = false }) {
  analysisMode ||= geneMode === "meta" ? "metagenomic" : "complete_genome";
  const supportedModes = new Set(["complete_genome", "annotate_cas_genes", "classify_cassette", "metagenomic"]);
  const normalizedMode = supportedModes.has(analysisMode) ? analysisMode : "complete_genome";
  const payload = {
    sequence: normalizeFastaInput(sequence),
    analysis_mode: normalizedMode,
    include_crispr_arrays: normalizedMode === "complete_genome" && Boolean(includeCrisprArrays),
  };
  const cleanName = String(filename || "").trim();
  if (cleanName) payload.filename = cleanName;
  return payload;
}

// Count the actual JSON body in bounded chunks without allocating a second
// UTF-8 copy of a potentially 110 MB document just to enable the button.
export function submissionBytes(payload) {
  const encoder = new TextEncoder();
  const { sequence } = payload;
  let total = encoder.encode(JSON.stringify({ ...payload, sequence: "" })).byteLength;
  for (let start = 0; start < sequence.length;) {
    let end = Math.min(start + 65_536, sequence.length);
    const last = sequence.charCodeAt(end - 1);
    if (end < sequence.length && last >= 0xd800 && last <= 0xdbff) end--;
    total += encoder.encode(JSON.stringify(sequence.slice(start, end))).byteLength - 2;
    start = end;
  }
  return total;
}
