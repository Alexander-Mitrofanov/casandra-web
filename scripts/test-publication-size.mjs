// Client parsing and byte accounting only. No HTTP, scientific software or jobs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inspectFasta } from "../frontend/src/fasta.js";
import { buildSubmission, submissionBytes } from "../frontend/src/submission.js";

const limits = JSON.parse(readFileSync(new URL("../frontend/tests/public-api/config.json", import.meta.url)));
const max = limits.input_policies.cas_only;
const onLine = 80;
assert.equal(max.max_total_bases % onLine, 0);
const prefix = ">placeholder\n";
const body = ("N".repeat(onLine) + "\n").repeat(max.max_total_bases / onLine);
const sequence = prefix + body;
const options = { keepSequence: false, recordLimit: max.max_records, maxHeaderCharacters: limits.max_header_characters };
const result = inspectFasta(sequence, options);
assert.equal(result.valid, true);
assert.equal(result.baseCount, max.max_total_bases);
assert.equal(result.recordCount, 1);
assert.ok(!("sequence" in result.records[0]));

const submission = buildSubmission({ sequence, filename: "client-only.fna", analysisMode: "complete_genome" });
const bytes = submissionBytes(submission);
const empty = Buffer.byteLength(JSON.stringify({ ...submission, sequence: "" }), "utf8");
const newlines = 1 + max.max_total_bases / onLine;
assert.equal(bytes, empty + prefix.length + body.length + newlines);
assert.ok(bytes <= max.max_request_bytes);

const tooMany = Array.from({ length: max.max_records + 1 }, (_, i) => ">row" + i + "\nN\n").join("");
const limited = inspectFasta(tooMany, options);
assert.ok(!limited.valid && limited.limited);
assert.equal(limited.recordCount, max.max_records);

console.log(JSON.stringify({
  scope: "Node client parsing and JSON byte count only",
  node: process.version,
  input_symbols: result.baseCount,
  input_characters: sequence.length,
  request_bytes: bytes,
  submission_events: 0,
  record_overflow_blocked_at: max.max_records + 1,
  secondary_sequence_retained: "sequence" in result.records[0],
}, null, 2));
