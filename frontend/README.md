# CasAndra browser client

This Vue 3 and Vite application serves the four analysis modes listed in the [project guide](../README.md). The [release record](release.json) identifies the intended service, model and saved assets.

## Local development and review

Run these commands from `frontend` with Node 24.

```bash
npm ci --ignore-scripts
npm test
npm run build:publication
```

`npm run dev` starts a local development server. `npm run build` produces a general-purpose build for a configured origin. For local configuration use an untracked environment file based on [.env.example](.env.example). `VITE_API_BASE_URL` specifies an exact HTTPS origin without a path. Loopback HTTP is supported for development. An empty value in a general build selects the page origin. `VITE_BASE_PATH` specifies the site's prefix.

The publication build reads [release.json](release.json). It refuses a conflicting API origin or site path. Run it in the full repository so the verifier can also inspect the backend modules and recorded API responses. It creates `dist/release.json` and `dist/site-build.json` alongside the page. A changed source, package lock, frontend configuration or output invalidates the build record. The [offline checker](../scripts/verify-publication.py) also checks the reviewed build digest. When preparing a new release, review the new build and its source and output inventories before changing the digest.

## Public reading routes

- `?guide=1` opens the guide. `?guide=1#examples` and `?guide=1#access` open the example list and the service notice.
- `?example=complete_genome` opens the saved full-reference result. The other three API mode names work the same way.
- The guide and saved example routes do not restore private jobs. A private recovery fragment directs the browser back to the analysis page.

**Test example** fills the form. **View saved result** reads the matching calculation without submitting a job. **Run on server** requests a new calculation. An edit or enabling the optional array search requires a new run. All four saved jobs used the local queue with arrays off. Their prediction files and applicable cassette exports matched the recorded public runs of 29 December 2026. A separate local capture ID records their origin.

File and example selection belong to the current mode. An interrupted or failed replacement blocks submission until the user edits, replaces or deliberately restores the previous input. Chosen files over two million characters use a read-only 4,000-character preview. The full file is checked and submitted. The browser counts UTF-8 bytes for the serialized request. The API has final authority over acceptance.

## Service status and submission

API calls use `/casandra/api/v1`. The public release checks health, configuration and model identity together within 15 seconds. A still unanswered startup metadata request gets at most one retry after seven seconds. Once headers arrive the browser waits for the body within the same deadline. A mismatch or unverified release holds uploads. The user can retry the status check or open an unedited saved result.

The public client verifies the service version again before sending data. Where explicitly supported it also checks general admission status. Availability cannot reserve a queue slot. No submission is automatically repeated. An ambiguous timeout or server error can mean that the first request reached the server. A confirmed capacity response can include a suggested delay. Editing and file replacement are disabled only during the actual submission.

## Private analysis links

The API receives the job capability in the `Authorization` header. The private analysis link carries the job ID and capability in a URL fragment. Opening the link removes the fragment from the address bar. The active credential is kept in tab-scoped session storage when available. Anyone with a valid link can open that job. Keep it out of screenshots, logs and support requests.

A second link opens a choice while a job is active or a new submission awaits confirmation. Save the first private link before switching. The second job must respond successfully before it replaces the stored credential. An invalid or expired second link leaves the first job accessible. Switching does not cancel the old job. Leaving clears this tab's credential. Access errors for the current job and the recorded expiry also clear it. A missing individual file does not expire the whole job.

Service operators can see submitted sequence and headers. Submit only non-sensitive research input. Retention and deletion are backend responsibilities. The form does not run inside another site's frame.

## Reading the exports

Genomic coordinates are one-based and inclusive on the original record. The map shows minus-strand arrows facing left. Metagenomic records remain separate. Protein modes preserve input order without inventing genomic positions.

Each saved input, job and result file is requested using its SHA-256 in the URL. The client also checks the bytes before displaying or saving them. For private jobs the client builds the artifact URL from the API route, job ID and artifact ID. It checks the recorded byte length and digest. A stored result identifies its own program and model where available. Older or incomplete release records are labelled separately.

The ZIP is available directly above the individual formats. **Raw evidence files** contains the native reports and manifests. Feature JSON and CSV list the reported features. For all translations from a genome or metagenome, including initial negatives, use `protein-predictions.jsonl` under raw evidence or `casandra/protein_predictions.jsonl` inside the ZIP. Each mode also offers its relevant FASTA exports. A CRISPR array search with no detections is distinguishable from a search that was never requested.
