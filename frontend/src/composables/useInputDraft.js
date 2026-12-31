import { computed, onBeforeUnmount, ref, watch } from "vue";
import { loadExampleInput } from "../examples.js";
import { isProteinAnalysis } from "../science.js";
import { readableBytes } from "../utils/formatting.js";

// A read belongs to one draft. An edit, a different file or a mode change
// supersedes it, even when the subsequent text happens to be identical.
export function useInputDraft(mode, limits, onChange) {
  const drafts = new Map();
  const defaultName = () => isProteinAnalysis(mode.value) ? "input.faa" : "input.fna";
  const empty = () => ({ sequence: "", filename: defaultName(), origin: "editor", issue: "" });
  const draft = ref(empty());
  const pending = ref("");
  let generation = 0;
  let controller;

  const invalidate = () => {
    generation += 1;
    controller?.abort();
    pending.value = "";
  };
  onBeforeUnmount(invalidate);
  watch(mode, (next, previous) => {
    if (pending.value && draft.value.sequence) draft.value.issue = "Input replacement was interrupted.";
    invalidate();
    drafts.set(previous, draft.value);
    draft.value = drafts.get(next) || empty();
    drafts.delete(next);
    onChange();
  }, { flush: "sync" });

  function edit(value) {
    invalidate();
    draft.value = { ...empty(), sequence: value };
    onChange();
  }

  function restore() {
    invalidate();
    draft.value.issue = "";
    onChange();
  }

  async function replace(origin, read) {
    invalidate();
    const id = generation;
    controller = new AbortController();
    pending.value = origin;
    draft.value.issue = "";
    onChange();
    try {
      const replacement = await read(controller.signal);
      if (id === generation) draft.value = { ...replacement, origin, issue: "" };
    } catch (issue) {
      if (id === generation) draft.value.issue = issue.message || "Could not read the selected input.";
    } finally {
      if (id === generation) {
        controller = undefined;
        pending.value = "";
      }
    }
  }

  function loadFiles(files) {
    if (!files.length) return;
    return replace("file", async () => {
      if (files.length !== 1) throw new Error("Choose one FASTA file at a time.");
      const [file] = files;
      if (Array.from(file.name || "").length > 255) {
        throw new Error("The file name exceeds 255 characters. Rename the file before selecting it.");
      }
      const limit = limits.value.maxRequestBytes;
      if (limit && file.size > limit) {
        throw new Error("The selected file exceeds the " + readableBytes(limit) + " request limit.");
      }
      let sequence;
      try {
        sequence = typeof file.arrayBuffer === "function"
          ? new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
          : await file.text();
      } catch {
        throw new Error("The FASTA file could not be read in this browser. Check that the file is UTF-8 text.");
      }
      if (!sequence.trim()) throw new Error("The selected file is empty.");
      return { sequence, filename: file.name || defaultName() };
    });
  }

  function loadExample() {
    return replace("example", async (signal) => {
      const { sequence, filename } = await loadExampleInput(mode.value, { signal });
      if (!sequence.trim()) throw new Error("The saved input is empty.");
      return { sequence, filename };
    });
  }

  return {
    draft, pending, edit, restore, loadFiles, loadExample,
    blocked: computed(() => Boolean(pending.value || draft.value.issue)),
    revision: () => generation,
  };
}
