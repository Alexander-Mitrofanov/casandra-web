<script setup>
import { onMounted, ref } from "vue";
import HeroHeader from "./components/shell/HeroHeader.vue";
import SiteFooter from "./components/shell/SiteFooter.vue";
import ExampleNote from "./components/shell/ExampleNote.vue";
import ReadingGuide from "./components/shell/ReadingGuide.vue";
import ResultsView from "./components/results/ResultsView.vue";
import { useServiceConfig } from "./composables/useServiceConfig.js";
import { loadExampleJob } from "./examples.js";
import { ANALYSIS_MODES } from "./science.js";

const { service, limits, refresh } = useServiceConfig();
const selection = new URLSearchParams(window.location.search).get("example");
const chosen = ANALYSIS_MODES.find(({ id }) => id === selection);
const example = ref(null);
const failed = ref(false);

onMounted(async () => {
  document.title = `CasAndra | ` + (chosen ? chosen.title + " example" : "How to read results");
  if (selection === null) {
    if (["#access", "#examples", "#case", "#evidence"].includes(window.location.hash)) {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
    }
    return;
  }
  if (!chosen) { failed.value = true; return; }
  try {
    example.value = await loadExampleJob(chosen.id);
  } catch {
    failed.value = true;
  }
});
</script>

<template>
  <div id="top" class="site-shell">
    <HeroHeader reading :service="service" @refresh="refresh"/>
    <main id="main-content">
      <ReadingGuide v-if="selection === null" :service="service"/>
      <template v-else-if="example">
        <ExampleNote :job="example" :service="service"/>
        <ResultsView :job="example" :max-artifact-bytes="limits.maxArtifactBytes"/>
      </template>
      <p v-else-if="failed" class="availability-note" role="alert">This saved example is unavailable. <a href="?guide=1#examples">Choose another example</a>.</p>
      <p v-else class="availability-note" role="status">Opening the saved result…</p>
    </main>
    <SiteFooter :service="service"/>
  </div>
</template>
