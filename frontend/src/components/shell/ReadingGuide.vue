<script setup>
import { computed } from "vue";
import ExampleDownload from "./ExampleDownload.vue";
import { release } from "../../release.js";
import { ANALYSIS_MODES } from "../../science.js";
defineProps({ service: { type: Object, required: true } });

const modes = computed(() => ANALYSIS_MODES.map(m => ({
  ...m,
  hint: {
    complete_genome: "A chromosome or long assembly. Compare 20 accepted proteins with two cassettes.",
    annotate_cas_genes: "Independent proteins. Compare three accepted calls with two initial negatives.",
    classify_cassette: "Four ordered proteins from one proposed cassette. Three calls support a type II-A prediction.",
    metagenomic: "Two short nucleotide fragments. Check each of the two reported cassettes on its own contig.",
  }[m.id],
})));
</script>

<template>
  <article class="reading-guide">
    <header class="guide-head">
      <div>
        <p class="guide-label">User guide</p>
        <h2>How to read results</h2>
        <p>Start with a saved example. Select a protein, check its neighbours and compare the call with the evidence in the export.</p>
      </div>
      <nav aria-label="On this page">
        <a href="#examples">Choose an example</a>
        <a href="#evidence">Check the evidence</a>
        <a href="#case">K-12 case study</a>
        <a href="#access">Licence &amp; privacy</a>
      </nav>
    </header>

    <section id="examples" class="guide-slab">
      <div><p class="guide-label">01 / Input</p><h3>Choose a mode</h3></div>
      <div>
        <p>Each link opens an interactive result saved with CasAndra {{ release.model.program_version }}. These four related demonstrations use the same <a :href="'examples/source-manifest.json?v=' + release.capture.source_manifest_sha256">public source record</a>. They do not test accuracy on unseen data.</p>
        <div v-for="mode of modes" :key="mode.id" class="tutorial-mode">
          <div>
            <a class="example-title" :href="'?example=' + mode.id">{{ mode.title }} <span aria-hidden="true">→</span></a>
            <p>{{ mode.hint }}</p>
          </div>
          <ExampleDownload :mode="mode.id" :label="'Download ' + (mode.sequenceType === 'protein' ? 'Protein' : 'DNA') + ' FASTA for ' + mode.title">{{ mode.sequenceType === 'protein' ? 'Protein' : 'DNA' }} FASTA</ExampleDownload>
        </div>
        <p v-if="service.releaseIssue" class="availability-note" role="status">{{ service.releaseIssue }} Saved examples remain available.</p>
        <p>For a fresh run, <a href="./">start an analysis</a>, choose a mode and select <strong>Test example</strong>, then <strong>Run on server</strong>. To use your own data, paste or upload plain-text FASTA with a unique identifier after each &gt; symbol. Check the input summary before you select <strong>Run analysis</strong>.</p>
      </div>
    </section>

    <section id="evidence" class="guide-slab">
      <div><p class="guide-label">02 / Output</p><h3>Check the evidence</h3></div>
      <div>
        <ol class="guide-steps">
          <li><strong>Count the decisions.</strong> In the <a href="?example=complete_genome">complete genome example</a>, 1,776 translations yield 20 accepted predictions, 35 withheld predictions and 1,721 initial negatives. The model withheld some initial calls after additional checks. Either kind of non-call can include a missed Cas protein.</li>
          <li><strong>Inspect the context.</strong> Open Explore results and select a marker. Use Exact data to check its strand, family, source and cassette membership. Genomic coordinates start at 1 and include both endpoints. A protein may be reported outside a cassette. Protein-only submissions have no measured genomic boundaries.</li>
          <li><strong>Read scores cautiously.</strong> A large score margin or a subtype confidence of 1 can accompany an incorrect boundary or a family error. The scores are uncalibrated. A nearby CRISPR array is a separate observation. Array searches are optional for complete genomes and were off in these examples.</li>
          <li><strong>Verify and save.</strong> Check the model, release and input in the provenance and download the complete result before expiry. The JSON and CSV describe the reported features. For genome and metagenome runs, see every translated protein, including initial negatives, in the separate file <code>protein-predictions.jsonl</code> or in the ZIP under <code>casandra/protein_predictions.jsonl</code>. The <a :href="'examples/capture-manifest.json?v=' + release.capture.manifest_sha256">capture record</a> describes the saved examples and the portable file names used in their downloads.</li>
        </ol>
      </div>
    </section>

    <section id="case" class="guide-slab">
      <div><p class="guide-label">03 / Evidence in practice</p><h3>One cassette in K-12</h3></div>
      <div>
        <p>On <a href="https://www.ncbi.nlm.nih.gov/nuccore/U00096.3" rel="noreferrer"><i>E. coli</i> K-12 MG1655</a>, dev5 reported 20 Cas protein calls. Only eight belong to the single reported type I-E cassette. Its predicted span is 2,878,569–2,887,219 on this chromosome. The other 12 require individual review.</p>
        <div class="case-counts" role="group" aria-label="K-12 predictions">
          <div><strong>20</strong>accepted calls</div>
          <div><strong>8</strong>in the cassette</div>
          <div><strong>12</strong>outside it</div>
        </div>
        <p>Two isolated calls illustrate the risk. The software labelled DksA as Cas10 and MoeB as Cas12g. Independent studies describe <a href="https://pubmed.ncbi.nlm.nih.gov/15294157/" rel="noreferrer">DksA in transcription</a> and <a href="https://pubmed.ncbi.nlm.nih.gov/11463785/" rel="noreferrer">MoeB in cofactor synthesis</a>. These findings give strong reasons to question both predictions. Even a well-documented <a href="https://pubmed.ncbi.nlm.nih.gov/23392250/" rel="noreferrer">type I-E locus</a> requires separate evidence of activity.</p>
        <p>This previously studied chromosome is a worked example. Its other isolated calls remain unresolved here.</p>
      </div>
    </section>

    <section id="access" class="guide-slab">
      <div><p class="guide-label">04 / Service</p><h3>Licence &amp; privacy</h3></div>
      <div>
        <p><strong>Evaluated release.</strong> The evaluation used CasAndra {{ release.model.program_version }} and backend {{ release.backend_version }} (API {{ release.api_version }}). This interface is {{ release.site_version }}. A recovered result may come from an earlier release. For the specific prediction, check the version in the result.</p>
        <p><strong>Access.</strong> The public workflow requires no account. The backend package lists the <a href="https://www.apache.org/licenses/LICENSE-2.0" rel="noreferrer">Apache License 2.0</a>. That software licence does not set the hosted service’s usage terms or grant rights to third-party data. The operator has yet to confirm separate service terms.</p>
        <p><strong>Before uploading.</strong> Use only non-sensitive research data you may share with the operator. Exclude clinical, identifying, confidential or restricted data, including anything in names and headers. A server run sends the FASTA and options to the operator. Saved examples load public files.</p>
        <p><strong>Private results.</strong> Anyone with the private link can access the analysis. Keep it out of publications, screenshots, support requests and shared browser history. The tab stores recovery information for the session. Leaving the analysis clears the tab’s link. It does not erase the server copy.</p>
        <p><strong>Expiry.</strong> <template v-if="service.retentionSeconds">The service currently sets expiry {{ service.retentionSeconds / 3600 }} hours after a job finishes.</template><template v-else>The current retention period could not be verified.</template> Refer to the expiry shown for your job and download its files promptly. Expiry ends access. It does not guarantee immediate removal of logs or backups.</p>
        <p><strong>Troubleshooting.</strong> Online means the service responded. Queue space can change and size or submission limits may still apply. If the service is full, follow any suggested wait before checking again. Saved examples remain available when the upload service is down. If a submission loses its connection, check the current tab and any saved private link before resubmitting. For software issues, use the <a href="https://github.com/Alexander-Mitrofanov/casandra-web/issues" rel="noreferrer">project tracker</a> with the version and a public example only.</p>
        <p><a href="./ATTRIBUTION.txt" rel="noopener noreferrer" target="_blank">Software and artwork credits</a> cover the browser interface and site illustrations.</p>
      </div>
    </section>
  </article>
</template>
