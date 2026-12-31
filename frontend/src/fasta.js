const NOT_DNA = /[^ACGTRYSWKMBDHVNacgtryswkmbdhvn]/;
const NOT_PROTEIN = /[^ACDEFGHIKLMNPQRSTVWYBXZJUOacdefghiklmnpqrstvwybxzjuo*]/;
// Match the backend's CR/LF boundaries and whitespace removal inside sequence lines.
const INLINE_SPACE = /[\s\u0085\u001c-\u001f]+/g;
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

export function normalizeFastaInput(value) {
  return String(value || "").replace(/^\uFEFF+/, "");
}

function* lines(text) {
  // Avoid allocating an array of every line in a large upload.
  const breaks = /\r\n?|\n/g;
  let start = 0;
  let end;
  while ((end = breaks.exec(text))) {
    yield text.slice(start, end.index);
    start = breaks.lastIndex;
  }
  if (start < text.length) yield text.slice(start);
}

export function inspectFasta(value, {
  maxHeaderCharacters = 200, sequenceType = "nucleotide", keepSequence = true, recordLimit = Infinity,
} = {}) {
  const clean = normalizeFastaInput(value);
  let text = clean.trim();
  const records = [];
  const errors = [];
  const issue = message => {
    if (errors.length < 10 && !errors.includes(message)) errors.push(message);
  };
  const ids = new Set();
  const protein = sequenceType === "protein";
  const unsupported = protein ? NOT_PROTEIN : NOT_DNA;
  const sequenceLabel = protein ? "protein" : "nucleotide";
  let current;
  let lineNumber = 0;
  let stopped = false;
  let baseCount = 0;
  let limited = false;

  if (clean.includes("\uFEFF")) issue("Remove the byte order mark inside the input.");
  if (!text) issue("Add at least one " + sequenceLabel + " FASTA record.");
  if (text && !text.startsWith(">")) {
    if (text.includes(">")) issue("Add a FASTA header to the first record before any sequence text.");
    text = ">sequence_1\n" + text;
  }

  function finish() {
    if (!current) return;
    if (!current.symbolCount && !stopped) issue("Record “" + (current.identifier || "unnamed") + "” has no sequence.");
    baseCount += current.symbolCount;
    stopped = false;
  }

  for (const raw of lines(text)) {
    lineNumber += 1;
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith(">")) {
      finish();
      if (records.length >= recordLimit) {
        limited = true;
        current = null;
        issue("More than " + recordLimit.toLocaleString() + " records. Input check stopped at the limit.");
        break;
      }
      const header = line.slice(1).trim();
      const identifier = header.split(INLINE_SPACE, 1)[0] || "";
      if (!identifier) issue("Line " + lineNumber + ": FASTA header is empty.");
      if (header.length > 2 * maxHeaderCharacters ||
          (header.length > maxHeaderCharacters && Array.from(header).length > maxHeaderCharacters)) {
        issue("Line " + lineNumber + ": FASTA header exceeds " + maxHeaderCharacters + " characters.");
      }
      if (/[\x00-\x08\x0a-\x1f\x7f]/.test(header)) {
        issue("Line " + lineNumber + ": FASTA header contains a control character.");
      }
      const idOk = SOURCE_ID.test(identifier);
      if (identifier && !idOk) {
        issue("Line " + lineNumber + ": record IDs must start with a letter or digit, contain only letters, digits, dot, underscore, colon, or dash, and be at most 120 characters.");
      }
      if (idOk && ids.has(identifier)) issue("Record identifier “" + identifier + "” is duplicated.");
      if (idOk) ids.add(identifier);
      current = { header, identifier, symbolCount: 0 };
      if (keepSequence) current.sequence = "";
      records.push(current);
      continue;
    }
    if (!current) {
      issue("Line " + lineNumber + ": sequence appears before a FASTA header.");
      continue;
    }
    const sequence = line.replace(INLINE_SPACE, "");
    if (!sequence) continue;
    if (errors.length < 10 && unsupported.test(sequence)) {
      const bad = new Set();
      for (const symbol of sequence) {
        if (unsupported.test(symbol)) bad.add(symbol);
        if (bad.size === 8) break;
      }
      issue("Line " + lineNumber + ": unsupported " + (protein ? "amino-acid" : "nucleotide") +
        " symbol" + (bad.size === 1 ? "" : "s") + " " + [...bad].join(", ") + ".");
    }
    if (protein) {
      const stop = sequence.indexOf("*");
      if (stopped || (stop >= 0 && (stop !== sequence.length - 1 || current.symbolCount + stop === 0))) {
        issue("Record “" + current.identifier.slice(0, 120) + "” may contain one stop symbol only at the end.");
      }
      stopped = stop >= 0;
    }
    current.symbolCount += sequence.length - (protein && sequence.endsWith("*") ? 1 : 0);
    if (keepSequence) current.sequence += sequence.toUpperCase();
  }
  finish();
  return { valid: records.length > 0 && !errors.length, records, recordCount: records.length, baseCount, errors, limited };
}

export function readableBases(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  if (number < 1_000) return `${number.toLocaleString()} bp`;
  if (number < 1_000_000) return `${(number / 1_000).toFixed(number < 10_000 ? 1 : 0)} kbp`;
  return `${(number / 1_000_000).toFixed(number < 10_000_000 ? 2 : 1)} Mbp`;
}

export function readableResidues(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  if (number < 1_000) return `${number.toLocaleString()} aa`;
  if (number < 1_000_000) return `${(number / 1_000).toFixed(number < 10_000 ? 1 : 0)} kaa`;
  return `${(number / 1_000_000).toFixed(number < 10_000_000 ? 2 : 1)} Maa`;
}
