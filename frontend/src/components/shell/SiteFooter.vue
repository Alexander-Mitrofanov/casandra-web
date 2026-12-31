<script setup>
defineProps({ service: { type: Object, required: true } });
</script>

<template>
  <footer class="site-footer">
    <p>Live service · {{ service.casandraVersion ? `CasAndra v${service.casandraVersion}` : 'CasAndra version unavailable' }}</p>
    <p class="software-notice">Backend package · <a href="https://www.apache.org/licenses/LICENSE-2.0" target="_blank" rel="noopener noreferrer">Apache 2.0</a> · <a href="?guide=1#access" target="_blank" rel="noopener noreferrer">Service terms</a></p>
  </footer>
</template>
