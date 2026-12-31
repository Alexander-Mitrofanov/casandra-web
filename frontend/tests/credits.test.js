import { readFileSync } from "node:fs";
import { render, screen, within } from "@testing-library/vue";
import { expect, it } from "vitest";
import ReadingGuide from "../src/components/shell/ReadingGuide.vue";

it("makes the scoped artwork and software credits accessible through the service guide", () => {
  render(ReadingGuide, { props: { service: { retentionSeconds: 86400 } } });
  const access = document.getElementById("access");
  const link = within(access).getByRole("link", { name: "Software and artwork credits" });
  expect(link).toHaveAttribute("href", "./ATTRIBUTION.txt");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link).toHaveAttribute("target", "_blank");
  expect(screen.getByText("Private results.")).toBeVisible();
  expect(screen.getByText(/24 hours after a job finishes/)).toBeVisible();
});

it("reserves the attribution file for credits and includes the runtime notices", () => {
  const page = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
  expect(page.querySelector("link[rel~=license]")).toBeNull();
  const help = page.querySelector("link[rel~=help][href='./ATTRIBUTION.txt']");
  expect(help?.getAttribute("title")).toBe("Software and artwork credits");
  const credits = readFileSync("public/ATTRIBUTION.txt", "utf8");
  for (const part of ["og.png", "figures/1", "creativecommons.org/licenses/by/4.0/",
    "portrait", "Vue contributors", "Vite core license", "Rolldown", "MIT License",
    "The above copyright notice", "Evan Wallace", "THE SOFTWARE IS PROVIDED"]) {
    expect(credits).toContain(part);
  }
  expect(credits).not.toContain("-----BEGIN");
});
