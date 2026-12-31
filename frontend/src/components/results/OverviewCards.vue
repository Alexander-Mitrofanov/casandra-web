<script setup>
import { computed } from "vue";

import { readableBases, readableResidues } from "../../fasta.js";
import { asArray, classificationMethodLabel, formatDuration, readableNumber } from "../../utils/formatting.js";

const props = defineProps({
  overview: { type: Object, required: true },
  analysisMode: { type: String, default: "complete_genome" },
  proteinPredictions: { type: Array, default: () => [] },
  cassetteClassification: { type: Object, default: () => ({}) },
  includeCrisprArrays: Boolean,
});
const proteinCount = computed(() => props.overview.protein_count ?? asArray(props.proteinPredictions).length);
const casProteinCount = computed(() => props.overview.cas_protein_count ?? asArray(props.proteinPredictions).filter((row) => row?.is_cas).length);
const noCasCount = computed(() => props.overview.baseline_negative_protein_count ?? Math.max(0, Number(proteinCount.value || 0) - Number(casProteinCount.value || 0) - Number(props.overview.abstained_protein_count || 0)));
const classification = computed(() => props.cassetteClassification.result || props.cassetteClassification.subtype || props.cassetteClassification.type || "unclassified");
</script>

<template>
  <dl v-if="analysisMode === 'annotate_cas_genes'" id="result-overview" class="overview-cards">
    <div><dt>Proteins inspected</dt><dd>{{ readableNumber(proteinCount) }}</dd><dd class="overview-note"><small>independent model inputs</small></dd></div>
    <div><dt>Cas proteins</dt><dd>{{ readableNumber(casProteinCount) }}</dd><dd class="overview-note"><small>family/profile calls</small></dd></div>
    <div><dt>{{ overview.baseline_negative_protein_count !== undefined ? "Original-core negatives" : "no cas" }}</dt><dd>{{ readableNumber(noCasCount) }}</dd><dd class="overview-note"><small>negative core calls</small></dd></div><div v-if="overview.abstained_protein_count !== undefined"><dt>Withheld calls</dt><dd>{{ readableNumber(overview.abstained_protein_count) }}</dd><dd class="overview-note"><small>not accepted Cas proteins</small></dd></div>
    <div><dt>Protein sequence</dt><dd>{{ readableResidues(overview.total_residues) }}</dd><dd class="overview-note"><small>amino-acid residues</small></dd></div>
    <div><dt>CasAndra time</dt><dd>{{ formatDuration(overview.wall_seconds) }}</dd><dd class="overview-note"><small>{{ readableNumber(proteinCount) }} proteins analyzed</small></dd></div>
  </dl>

  <dl v-else-if="analysisMode === 'classify_cassette'" id="result-overview" class="overview-cards">
    <div><dt>Input proteins</dt><dd>{{ readableNumber(cassetteClassification.protein_count ?? overview.protein_count) }}</dd><dd class="overview-note"><small>FASTA order preserved</small></dd></div>
    <div><dt>Cas proteins</dt><dd>{{ readableNumber(cassetteClassification.cas_gene_count ?? overview.cas_protein_count) }}</dd><dd class="overview-note"><small>contributing model calls</small></dd></div>
    <div><dt>Classification</dt><dd class="result-value">{{ classification }}</dd><dd class="overview-note"><small>predicted type or subtype</small></dd></div>
    <div><dt>Method</dt><dd class="result-value" :title="cassetteClassification.method">{{ classificationMethodLabel(cassetteClassification.method) }}</dd><dd class="overview-note"><small>classification strategy</small></dd></div>
    <div><dt>CasAndra time</dt><dd>{{ formatDuration(overview.wall_seconds) }}</dd><dd class="overview-note"><small>{{ readableResidues(overview.total_residues) }} inspected</small></dd></div>
  </dl>

  <dl v-else-if="analysisMode === 'metagenomic'" id="result-overview" class="overview-cards">
    <div><dt>Cas proteins</dt><dd>{{ readableNumber(overview.cas_protein_count) }}</dd><dd class="overview-note"><small>sequence-model calls</small></dd></div>
    <div><dt>Cas cassettes</dt><dd>{{ readableNumber(overview.cassette_count) }}</dd><dd class="overview-note"><small>metagenomic neighborhoods</small></dd></div>
    <div><dt>Sequences analyzed</dt><dd>{{ readableNumber(overview.contig_count) }}</dd><dd class="overview-note"><small>processed independently</small></dd></div>
    <div><dt>Nucleotide sequence</dt><dd>{{ readableBases(overview.total_bases) }}</dd><dd class="overview-note"><small>across all source records</small></dd></div>
    <div><dt>CasAndra time</dt><dd>{{ formatDuration(overview.wall_seconds) }}</dd><dd class="overview-note"><small>{{ readableNumber(overview.gene_count) }} genes inspected</small></dd></div>
  </dl>

  <dl v-else id="result-overview" class="overview-cards">
    <div><dt>Cas proteins</dt><dd>{{ readableNumber(overview.cas_protein_count) }}</dd><dd class="overview-note"><small>sequence-model calls</small></dd></div>
    <div><dt>Cas cassettes</dt><dd>{{ readableNumber(overview.cassette_count) }}</dd><dd class="overview-note"><small>genomic neighborhoods</small></dd></div>
    <div><dt>CRISPR arrays</dt><dd :class="{ 'result-value': !includeCrisprArrays }">{{ includeCrisprArrays ? readableNumber(overview.crispr_array_count) : 'Not requested' }}</dd><dd class="overview-note"><small>{{ includeCrisprArrays ? 'CRISPRidentify' : 'optional detector disabled' }}</small></dd></div>
    <div><dt>Nucleotide sequence</dt><dd>{{ readableBases(overview.total_bases) }}</dd><dd class="overview-note"><small>{{ readableNumber(overview.contig_count) }} contig{{ Number(overview.contig_count) === 1 ? '' : 's' }}</small></dd></div>
    <div><dt>CasAndra time</dt><dd>{{ formatDuration(overview.wall_seconds) }}</dd><dd class="overview-note"><small>{{ readableNumber(overview.gene_count) }} genes inspected</small></dd></div>
  </dl>
</template>
