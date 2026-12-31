# CasAndra Web

CasAndra Web is a queue-backed application for detecting, annotating, and
classifying Cas genes from nucleotide or protein FASTA. CasAndra is the
authoritative Cas caller. CRISPRidentify v2 is an optional, independent source
of CRISPR-array context for complete-genome jobs; coordinate proximity never
changes a Cas call or subtype.

- Live application: <https://alexander-mitrofanov.github.io/casandra-web/>
- Public API health: <https://casandra-web-server-1.tail58d78e.ts.net/casandra/api/v1/health>
- Source repository: <https://github.com/Alexander-Mitrofanov/casandra-web>

The frontend is a static Vue 3/Vite site for GitHub Pages. The backend is a
FastAPI control plane, SQLite WAL queue, single CPU-only scientific worker,
cleanup service, and loopback-only Nginx edge on a dedicated de.NBI VM. Its
scientific runtime is an integrity-verified copy of the Workbench release; the
deployment does not modify or route through the Workbench services.

Optional trained bundles can be kept alongside the packaged default using the
[named model registry and switch/rollback procedure](docs/model-variants.md).

## Website release

The [browser interface](frontend/README.md) is version 1.1.0-rc.1. Its
[release record](frontend/release.json) pairs CasAndra 0.3.0.dev5 with
backend 0.2.0.dev3 and API 1.2.0. The browser checks the service before
uploading. The [saved examples](https://alexander-mitrofanov.github.io/casandra-web/?guide=1#examples)
remain usable when the API is unavailable. Their local capture ID is
separate from the public deployment ID. The four modes share a public
reference and cannot establish accuracy on unseen data.

## Four-mode analysis contract

`POST /casandra/api/v1/jobs` accepts one `analysis_mode` and a plain FASTA in
`sequence`. The mode fixes the input alphabet and scientific route:

| `analysis_mode` | Input and fixed behavior | Primary result |
| --- | --- | --- |
| `complete_genome` | One or more nucleotide FASTA records; deterministic `single` gene calling | Detect, annotate, and classify Cas genes and genomic cassettes |
| `annotate_cas_genes` | A potentially large amino-acid FASTA batch; every record is evaluated independently | One accepted family, withheld call or original-core negative per input. The raw label `no cas` alone cannot distinguish the last two outcomes. Inspect the decision status. |
| `classify_cassette` | One ordered amino-acid FASTA representing one putative cassette | One coordinate-free CRISPR–Cas cassette classification; record order supplies architecture evidence for Type II and Type III systems |
| `metagenomic` | One or more nucleotide FASTA records; each record is processed independently with `meta` gene calling | Per-record Cas gene detection and classification |

`include_crispr_arrays` is optional, defaults to `false`, and is valid only
with `complete_genome`. When true, CRISPRidentify adds array coordinates and
evidence categories as context. It remains independent of CasAndra and does not
confirm, reject, or alter a Cas prediction. Protein modes never invent genomic
coordinates, and metagenomic mode never runs array detection.

Compatibility exception: a pre-1.1 request that omits `analysis_mode` is
treated as the legacy complete-genome contract and defaults array detection to
`true`. New clients must always send `analysis_mode`; for those requests,
omitting `include_crispr_arrays` retains the documented `false` default.

The common progress path is `queued -> casandra -> indexing -> packaging ->
completed`. The scientific phase is presented as finding Cas genes, annotating
proteins, or classifying a cassette according to the mode. A
`crispridentify` phase appears only for `complete_genome` with array detection
requested. Every completed job provides `result-summary.json` and
`casandra-results.zip`. It also provides the complete, schema-versioned
`casandra-results.json`, an RFC-4180 `casandra-results.csv`, and mode-appropriate
FASTA exports. Genome modes provide Cas proteins (`.faa`) and coding DNA
(`.fna`); requested arrays add interval and repeat/spacer FASTA. Protein
annotation provides all submitted proteins and a Cas-only FASTA, while cassette
classification provides the same two scopes in submitted order. These exports
are generated server-side from the validated, untruncated result and are also
included in the ZIP.

The authenticated JSON is also the frontend's lazy interactive-detail source:
every Cas gene, submitted protein, and CRISPR array carries its validated
annotation and sequence contents. Raw sequences remain absent from the bounded,
repeatedly-polled job summary.

Genome modes additionally expose `cas_proteins.tsv`,
`cassettes.tsv`, `casandra.gff3`, and CasAndra run/manifest provenance. Protein
annotation exposes `protein-predictions.jsonl` plus CasAndra run/manifest
provenance. Cassette classification exposes
`protein-predictions.jsonl`, `cassette-classification.json`, and CasAndra
run/manifest provenance. Array artifacts exist only when array detection was
requested.

An arrays-off result is explicit rather than ambiguous:

- `include_crispr_arrays` is `false`;
- the array collection is empty, and genome summaries report a zero array
  count;
- provenance reports array detection as `not_requested`; and
- there is no CRISPRidentify phase or CRISPRidentify artifact.

This differs from a requested CRISPRidentify run that completed successfully
and found no accepted arrays. Live nucleotide and protein record/length limits
are advertised by `GET /casandra/api/v1/config`; clients must use the limits
for the selected input kind rather than assuming nucleotide base limits apply
to amino-acid batches.

The bundled complete-genome showcase uses the full 1,852,433-base
`NC_002737.2` RefSeq record with array detection off. The evaluated local
queue produced 20 accepted, 35 withheld and 1,721 original-core negative
outcomes across 1,776 translations. Two cassettes were reported. The
complete prediction file is `protein-predictions.jsonl` or
`casandra/protein_predictions.jsonl` inside the ZIP.

Type II and Type III cassette subtypes use the packaged ordered-profile
architecture ExtraTrees model. The direct profile result remains in the
scientific output as supporting evidence. The Type II routing addition has a
targeted canonical-locus regression, while aggregate accuracy has not been
re-estimated; the bundle metadata records that boundary explicitly.

The underlying coordinate-free cassette route is also available from the
installed CasAndra CLI:

```bash
casandra classify-cassette \
  --input putative_cas_genes.faa \
  --output cassette_output
```

## Production topology

```text
GitHub Pages
    |
    | HTTPS API requests
    v
Tailscale Funnel :443 (TLS termination + PROXY protocol v2)
    |
    v
127.0.0.1:8082 (Nginx, PROXY-v2 required)
    |
    v
127.0.0.1:8010 (FastAPI)
    |
    v
SQLite + private jobs on /srv/casandra
    ^
    |
single systemd worker
    |                 |
    v                 v
 CasAndra      CRISPRidentify v2
```

Only Tailscale Funnel can reach Nginx's loopback listener. The API also binds
only to loopback, the worker accepts no network requests, and submitted data is
stored on the dedicated 200-GB volume.

Deployment templates and [earlier installation notes](docs/standalone-deployment.md)
describe their respective releases. Check the [live version](https://casandra-web-server-1.tail58d78e.ts.net/casandra/api/v1/version)
and [current limits](https://casandra-web-server-1.tail58d78e.ts.net/casandra/api/v1/config)
for the active service. Updating the static site does not require restarting the worker.

## Layout

- `backend/` — FastAPI, durable queue, worker, output validation, and tests.
- `frontend/` — Vue/Vite submission and Cas-focused visualization.
- `deploy/systemd/` and `deploy/nginx/` — active standalone service and private
  edge definitions.
- `deploy/docker/` — credential-safe E2E tooling and an alternate container
  compatibility profile.
- `deploy/caddy/` — dedicated unprivileged API edge image.
- `docs/` — architecture and operations documentation.
- `.github/workflows/pages.yml` — frontend test/build and Pages publication.

Only `frontend/dist/` is public. Never publish environment files, submitted
sequence, queue databases, job artifacts, bearer capabilities, or private
logs.

## Local verification

```bash
cd backend
python3.12 -m venv .venv
.venv/bin/pip install -e '.[test]'
.venv/bin/ruff check src tests ../deploy/docker/smoke-e2e.py
.venv/bin/pytest
.venv/bin/pip check

cd ../frontend
npm ci --ignore-scripts
npm test
npm run build:publication

cd ..
bash -n deploy/docker/*.sh deploy/caddy/*.sh
CASANDRA_WEB_ENV_FILE="$PWD/deploy/docker/casandra-web.env.example" \
  docker compose -f deploy/docker/compose.yml config --quiet
```

## Checked-in production policy

The reviewed standalone de.NBI target has 4 vCPUs, approximately 8 GB RAM, and
one scientific worker using up to 3 CPU threads. Cas-only nucleotide
jobs (`metagenomic`, or `complete_genome` without
arrays) may contain at most 110 million request bytes, 100 million bases, and
10,000 records. The independently executed CRISPRidentify array option keeps
its reviewed 4.5-million-byte, 2-million-base, 20-record limits; protein uploads
retain the reviewed 4.5-million-byte request limit. The service
retains at most 20 jobs/250 million input bases, accepts 30 submissions per
client per hour, enforces an 8-hour absolute queue/runtime deadline and 24-hour
terminal retention, and admits work only with 20 GB and 100,000 inodes free.
Each job is capped at 2 GB.

The configured API and worker hard limits are 1.5 GiB and 5 GiB. On an earlier installation, a
100-million-base, 1,000-record request completed through the deployed Nginx
web edge in 72.07 seconds with API/worker cgroup peaks of 773,603,328 and
3,371,184,128 bytes, zero memory-pressure events, and zero service restarts.
This historical capacity check does not measure dev5 throughput.
See [Capacity validation](docs/capacity-validation.md) for the deterministic
fixture, exact commands, and measurement boundary.

These are host-survival controls, not scientific limits or an SLA. Anonymous
submission is suitable only for non-sensitive research sequence unless the
operator adds the institutional authentication, encrypted storage, auditing,
and governance required for sensitive data.
