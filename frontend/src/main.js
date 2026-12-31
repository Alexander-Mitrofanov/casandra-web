import { createApp } from "vue";

import App from "./App.vue";
import { applyFrameBootPolicy } from "./frameGuard.js";
import PublicGuide from "./PublicGuide.vue";
import "./styles.css";
import "./guide.css";

if (applyFrameBootPolicy(window, document)) {
  const page = new URL(window.location.href);
  const reading = page.searchParams.get("guide") === "1" || page.searchParams.has("example");
  function handleRecovery() {
    // Recovery requires the private workspace. Never fetch private jobs in a tutorial.
    if (reading && window.location.hash.startsWith("#recover=")) {
      window.location.replace(page.pathname + window.location.hash);
      return true;
    }
    return false;
  }
  if (!handleRecovery()) {
    if (reading) window.addEventListener("hashchange", handleRecovery);
    createApp(reading ? PublicGuide : App).mount("#root");
  }
}
