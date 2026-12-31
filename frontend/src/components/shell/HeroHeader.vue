<script setup>
import ServiceStatus from "./ServiceStatus.vue";
import BrandMark from "../common/BrandMark.vue";

defineProps({ reading: Boolean, service: { type: Object, required: true } });
defineEmits(["refresh"]);
</script>

<template>
  <header class="hero">
    <div class="topbar">
      <div class="brand-identity">
        <BrandMark/>
        <div class="brand-copy">
          <h1 aria-label="CasAndra. Cas proteins detection, annotation and classification pipeline"><a class="brand-link" :href="reading ? './' : '#top'" aria-label="CasAndra home">CasAndra</a></h1>
          <p class="hero-statement">Detect, annotate, and classify Cas proteins from nucleotide or protein FASTA.</p>
        </div>
      </div>
      <nav class="help-nav" aria-label="CasAndra resources">
        <a v-if="reading" href="./">Start analysis</a>
        <a v-else href="?guide=1" target="_blank" rel="noopener noreferrer">How to read results</a>
        <a href="?guide=1#access" :target="reading ? '_self' : '_blank'" rel="noopener noreferrer">Licence &amp; privacy</a>
      </nav>
      <ServiceStatus :service="service" @refresh="$emit('refresh')"/>
    </div>
  </header>
</template>
