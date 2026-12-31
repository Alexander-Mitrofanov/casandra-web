#!/usr/bin/env python3
"""Offline browser QA against the actual dist and three recorded API responses."""

from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import re
import runpy
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "frontend/dist"
VERIFY = runpy.run_path(str(ROOT / "scripts/verify-publication.py"))
RELEASE = VERIFY["release"]()
ORIGIN = RELEASE["public_origin"]
HOME = ORIGIN + RELEASE["base_path"]
API = RELEASE["api_origin"] + "/casandra/api/v1/"
MODES = RELEASE["capture"]["modes"]


def check(ok, issue):
    if not ok:
        raise RuntimeError(issue)


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Review:
    """Only serve regular, pre-verified disk fixtures. Never continue a request."""

    def __init__(self, browser, args):
        self.args = args
        self.site = {key: (DIST / key).read_bytes() for key in VERIFY["inventory"](DIST)}
        self.responses = {
            key: json.loads((args.api / (key + ".json")).read_bytes())
            for key in ("config", "health", "version")
        }
        # Firefox applies its offline switch before Playwright can fulfill the
        # first navigation. Route every URL locally and forbid network fallback.
        self.context = browser.new_context(
            offline=args.browser != "firefox",
            proxy={"server": "http://127.0.0.1:1"} if args.browser == "firefox" else None,
            service_workers="block",
            accept_downloads=True,
        )
        self.calls = []
        self.errors = []
        self.scenario = ""
        self.context.route("**/*", self.serve)
        self.page = self.context.new_page()
        self.page.set_default_timeout(8_000)
        self.page.on("pageerror", lambda error: self.errors.append(str(error)[:150]))
        self.page.on("console", lambda msg: self.on_console(msg))
        self.viewports = []
        self.downloads = []
        self.artifacts = 0
        self.alerts = []

    def on_console(self, msg):
        if msg.type == "error" and not self.scenario:
            self.errors.append(msg.text[:170])

    def serve(self, route):
        request = route.request
        address = request.url
        url = urlsplit(address)
        headers = {"Access-Control-Allow-Origin": ORIGIN, "Cache-Control": "no-store"}
        self.calls.append((request.method, url.path))
        if request.method == "GET" and address.startswith(HOME):
            key = url.path.removeprefix(RELEASE["base_path"]) or "index.html"
            if key in self.site:
                data = self.site[key]
                if key.startswith("examples/"):
                    if parse_qs(url.query).get("v") != [digest(data)]:
                        self.errors.append("Unpinned example request " + key)
                    if self.scenario == "stale" and key.endswith("/job.json"):
                        data = b'{"status":"completed","summary":{"analysis_mode":"old"}}'
                media = mimetypes.guess_type(key)[0] or "application/octet-stream"
                if media.startswith("text/"):
                    media += "; charset=utf-8"
                route.fulfill(status=200, body=data, content_type=media)
                return
        if request.method == "GET" and address.startswith(API):
            name = address[len(API) :]
            if name in self.responses:
                if self.scenario == "unavailable":
                    route.fulfill(status=503, headers=headers, json={"detail": "Unavailable"})
                    return
                data = self.responses[name]
                if self.scenario == "conflict" and name == "config":
                    data = {**data, "max_protein_residues": data["max_record_residues"] + 1}
                if self.scenario == "web-change" and name == "version":
                    data = {**data, "web_release_id": "0" * 64}
                if self.scenario == "drift" and name == "version":
                    data = {**data, "casandra_program_version": "0.3.0.dev2"}
                route.fulfill(status=200, headers=headers, json=data)
                return
        self.errors.append("Unexpected request " + request.method + " " + url.path)
        route.abort()

    def open(self, query="", width=1280):
        self.page.set_viewport_size({"width": width, "height": 900})
        response = self.page.goto(HOME + query, wait_until="domcontentloaded")
        self.page.wait_for_load_state("networkidle")
        if not self.page.locator("#root").is_visible():
            print(
                "Startup",
                response.status,
                self.page.title(),
                self.page.content()[:230],
                self.errors[:3],
                self.calls[:8],
                flush=True,
            )
        self.page.locator("#root").wait_for(state="visible")

    def snapshot(self, name):
        if self.args.screens:
            self.args.screens.mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=self.args.screens / (name + ".png"), animations="disabled")

    def inspect(self):
        for name, query in (
            ("landing", ""),
            ("guide", "?guide=1"),
            ("example", "?example=classify_cassette"),
        ):
            self.open(query)
            self.snapshot(name)
            print(name, self.page.locator("body").inner_text()[:350])
            print(self.page.locator("h1,h2,h3").all_text_contents()[:14])
            print(self.page.locator("button").all_text_contents()[:9])
            print("errors", self.errors[:4], flush=True)

    def measure(self, name):
        for width in (320, 390, 768, 1280):
            self.page.set_viewport_size({"width": width, "height": 900})
            actual = self.page.evaluate("""() => {
              const root = document.documentElement;
              const ids = [...document.querySelectorAll('[id]')].map(e => e.id).filter(Boolean);
              const inputs = [...document.querySelectorAll('button:not([hidden]),input,textarea,select')];
              return [root.scrollWidth - root.clientWidth, ids.length - new Set(ids).size,
                inputs.filter(e => e.offsetWidth && !(e.textContent?.trim() || e.getAttribute('aria-label')
                  || e.labels?.length || e.hasAttribute('aria-labelledby') || e.getAttribute('title'))).length];
            }""")
            self.viewports.append([name, width, *actual])
            if width in (320, 1280):
                self.snapshot(name + "-" + str(width))
            if actual != [0, 0, 0]:
                print(
                    name,
                    width,
                    self.page.evaluate("""() => {
                  const nodes = [...document.querySelectorAll('body *')];
                  function clipped(e) {
                    for (let a = e.parentElement; a; a = a.parentElement) {
                      if (['auto','hidden','clip','scroll'].includes(getComputedStyle(a).overflowX)) return true;
                    }
                    return false;
                  }
                  return {
                    wide: nodes.filter(e => e.getBoundingClientRect().right > innerWidth && !clipped(e))
                         .slice(-6).map(e => [e.tagName,e.parentElement.className,e.className,e.textContent?.slice(0,48)]),
                    unnamed: nodes.filter(e => e.matches('button:not([hidden]),input,textarea,select') && e.offsetWidth &&
                     !(e.textContent?.trim() || e.getAttribute('aria-label') || e.labels?.length ||
                        e.hasAttribute('aria-labelledby') || e.getAttribute('title')))
                        .slice(0,3).map(e=>e.outerHTML.slice(0,135))
                  }
                }"""),
                    flush=True,
                )
            check(
                actual == [0, 0, 0],
                f"{name} {width}px: overflow, duplicate IDs, unnamed controls = {actual}",
            )

    def download(self, button, expected):
        # Pace serial downloads. The UI offers one complete ZIP for a bulk request.
        self.page.wait_for_timeout(275)
        with self.page.expect_download(timeout=8_000) as download_info:
            button.click()
        item = download_info.value
        name = item.suggested_filename
        check(name in expected, f"Unexpected download {name}")
        check(
            item.failure() is None and digest(item.path().read_bytes()) == expected.pop(name),
            f"Wrong download bytes: {name}",
        )
        self.downloads.append(name)
        item.delete()

    def verify(self):
        page = self.page
        self.open()
        expect(page.get_by_text("Service online", exact=True)).to_be_visible()
        self.measure("home")
        page.get_by_role("button", name=re.compile("Test example")).click()
        page.get_by_role("button", name="View saved result").click()
        expect(page.locator("#example-result #results-heading")).to_be_visible()
        check(
            "20 supported Cas calls" in page.locator("#example-result").inner_text(),
            "Genome count differs",
        )
        self.open("?guide=1#examples")
        self.measure("guide")
        for i, mode in enumerate(MODES):
            entry = page.locator(".tutorial-mode").nth(i)
            link = entry.locator("a.example-title")
            check(link.get_attribute("href") == "?example=" + mode, "Wrong mode link")
            job = json.loads(self.site["examples/" + mode + "/job.json"])
            filename = job["input"]["filename"]
            self.download(
                entry.locator(".example-download"), {filename: MODES[mode]["input_sha256"]}
            )
        for mode, pins in MODES.items():
            self.open("?example=" + mode)
            expect(page.locator("#results-heading")).to_be_visible()
            expect(page.get_by_role("alert")).to_have_count(0)
            job = json.loads(self.site["examples/" + mode + "/job.json"])
            self.measure(mode)

            for summary in page.locator("#result-specificity details > summary").all():
                summary.click()
            note = page.locator(".snapshot-note")
            expect(note).to_contain_text(RELEASE["model"]["program_version"])
            expect(note).to_contain_text("model checksum match")
            check("0.3.0.dev2" not in page.locator("body").inner_text(), "Stale result label")
            self.download(
                note.locator(".example-download"), {job["input"]["filename"]: pins["input_sha256"]}
            )
            raw = page.locator("details.raw-evidence-downloads")
            raw.locator("summary").click()
            self.measure(mode + "-expanded")
            downloads = page.locator("#result-downloads .artifact-list button")
            expected = {item["name"]: item["sha256"] for item in job["artifacts"]}
            expect(downloads).to_have_count(len(expected))
            for index in range(downloads.count()):
                self.download(downloads.nth(index), expected)
                self.artifacts += 1
            check(not expected, f"{mode}: missing downloads")
            expect(page.get_by_role("alert")).to_have_count(0)
        check(
            self.artifacts == sum(p["artifact_count"] for p in MODES.values())
            and len(self.downloads) == self.artifacts + 2 * len(MODES),
            "Wrong number of result or input files",
        )
        self.scenario = "web-change"
        self.open("?example=annotate_cas_genes", width=320)
        note = page.locator(".snapshot-note")
        expect(note).to_contain_text("web deployment differs")
        expect(note).to_contain_text("New uploads are paused")
        expect(note).not_to_contain_text("model checksum match")
        expect(page.locator("#results-heading")).to_be_visible()
        self.alerts.append("direct example warns on changed deployment ID with unchanged model")
        self.scenario = "stale"
        self.open("?example=annotate_cas_genes")
        expect(page.get_by_role("alert")).to_contain_text("unavailable")
        expect(page.locator("#results-heading")).to_have_count(0)
        self.alerts.append("mismatched bytes blocked")
        for scenario in ("unavailable", "drift", "conflict"):
            self.scenario = scenario
            self.open(width=390)
            page.get_by_role("button", name=re.compile("Test example")).click()
            view = page.get_by_role("button", name="View saved result")
            expect(view).to_be_enabled()
            upload = page.get_by_role("button", name="Run on server")
            if upload.count():
                expect(upload).to_be_disabled()
            if scenario == "conflict":
                expect(page.locator("body")).to_contain_text("conflicting input settings")
            if scenario == "drift":
                expect(page.locator("body")).to_contain_text("differs from the release")
            view.click()
            expect(page.locator("#example-result #results-heading")).to_be_visible()
            self.alerts.append(scenario + ": viewing available, upload blocked")
        check(not self.errors, str(self.errors[:5]))
        check(
            all(method == "GET" and "/jobs" not in path for method, path in self.calls),
            "Unexpected job or write",
        )
        return {
            "browser": self.args.browser,
            "version": self.context.browser.version,
            "mode": "offline browser with intercepted fixtures",
            "external_requests": 0,
            "layout_checks": self.viewports,
            "inputs": len(self.downloads) - self.artifacts,
            "artifact_downloads": self.artifacts,
            "checksummed_downloads": len(self.downloads),
            "job_requests": 0,
            "failure_scenarios": self.alerts,
            "errors": self.errors,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", default=ROOT / "frontend/tests/public-api", type=Path)
    parser.add_argument("--browser", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--executable", type=Path, help="Local Playwright browser executable")
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--inspect", action="store_true")
    args = parser.parse_args()
    VERIFY["verify"](dist=DIST, api=args.api)
    with sync_playwright() as pw:
        browser = getattr(pw, args.browser).launch(
            headless=True,
            executable_path=args.executable,
        )
        review = Review(browser, args)
        try:
            if args.inspect:
                review.inspect()
            else:
                print(json.dumps(review.verify(), indent=2))
        finally:
            review.context.close()
            browser.close()


if __name__ == "__main__":
    main()
