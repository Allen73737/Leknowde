import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import {
  CREDENTIALS_READY,
  REPOSITORY_ID,
  SUPPLY_READY,
  SUPPLY_REPOSITORY_ID,
  signIn,
} from "./support";

test.skip(
  !CREDENTIALS_READY,
  "Set LK_E2E_EMAIL, LK_E2E_PASSWORD and LK_E2E_REPO_ID, then start the stack. See e2e/README.md.",
);

async function expectNoHorizontalOverflow(page: import("@playwright/test").Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test("assistant exposes capabilities, limits and saved personalisation", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto(`/app/repositories/${REPOSITORY_ID}/assistant`, {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByText("Repository assistant", { exact: true }).first()).toBeVisible();

  const capabilitySummary = page.locator("summary", { hasText: "capabilities & limits" });
  await capabilitySummary.click();
  await expect(page.getByText("Cannot do", { exact: true })).toBeVisible();
  await expect(page.getByText(/Browse GitHub or GitLab live/).first()).toBeVisible();
  await expect(
    page.getByText(/User preferences adjust detail, tone and focus only/).first(),
  ).toBeVisible();

  const preferenceSummary = page.locator("summary", { hasText: "Assistant preferences" });
  await preferenceSummary.click();
  await page.locator("#assistant-pref-detail").selectOption("thorough");
  await page.locator("#assistant-pref-style").selectOption("mentor");
  await page.locator("#assistant-pref-focus").fill("security");
  await page.getByRole("button", { name: "Save preferences", exact: true }).click();
  await expect(page.getByText(/Saved\. Your preferences apply to new questions/)).toBeVisible();

  await page.reload({ waitUntil: "domcontentloaded" });
  const reloadedSummary = page.locator("summary", { hasText: "Assistant preferences" });
  await expect(reloadedSummary).toContainText("detail: thorough · style: mentor · custom focus");

  const question = page.getByLabel("Question about this repository");
  await question.fill("What is this repository about?");
  await page.getByRole("button", { name: "Send question" }).click();

  const followUps = page.getByText("Follow-up questions", { exact: true });
  await expect(followUps).toBeVisible({ timeout: 45_000 });
  await expect(question).toBeEditable({ timeout: 45_000 });
  const planSummary = page.locator("summary", { hasText: "How this question was planned" }).first();
  await planSummary.click();
  await expect(page.getByText(/Personalisation: detail thorough, style mentor, focus "security"/)).toBeVisible();
  await expect(page.getByText(/Intent guidance/)).toHaveCount(0);
  await expect(page.getByText(/answer contract/i).first()).toBeVisible();

  // Restore defaults so a shared local account is not left customised.
  await page.request.put("/api/lk/users/me/assistant-preferences", {
    data: { detail: "balanced", style: "technical", focus: "" },
  });
});

test("supply chain shows manifest diagnostics, labelled exports and PDF", async ({ page }) => {
  test.skip(!SUPPLY_READY, "Set LK_E2E_SUPPLY_REPO_ID to run the supply-chain depth spec.");
  test.slow();
  await signIn(page);
  await page.goto(`/app/repositories/${SUPPLY_REPOSITORY_ID}/dependencies`, {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByText("SBOM and licence inventory", { exact: true })).toBeVisible();
  await expect(page.getByText("Per-manifest parser diagnostics (2)", { exact: true })).toBeVisible();
  await expect(page.getByText(/package-lock\.json/).first()).toBeVisible();
  await expect(page.getByText(/requirements\.txt/).first()).toBeVisible();
  await expect(page.getByText(/parsed/).first()).toBeVisible();

  const sbomJson = page.getByRole("link", { name: "SBOM JSON" });
  await expect(sbomJson).toHaveAttribute("href", /\/sbom\?format=json/);
  await expect(page.getByRole("link", { name: "SBOM XML" })).toHaveAttribute(
    "href",
    /\/sbom\?format=xml/,
  );

  await expect(page.getByText("Pattern-based risk scan", { exact: true })).toBeVisible();
  await expect(page.getByText("pattern-based scan", { exact: true }).first()).toBeVisible();
  const riskSarif = page.getByRole("link", { name: "SARIF 2.1.0" });
  await expect(riskSarif).toHaveAttribute("href", /\/risk\/export\?format=sarif/);
  await expect(page.getByRole("link", { name: "CI JSON" })).toHaveAttribute(
    "href",
    /\/risk\/export\?format=json/,
  );

  const [sarifDownload] = await Promise.all([
    page.waitForEvent("download"),
    riskSarif.click(),
  ]);
  expect(sarifDownload.suggestedFilename()).toMatch(/-risk\.sarif$/);
  const sarifPath = await sarifDownload.path();
  expect(sarifPath).toBeTruthy();
  const sarifBody = JSON.parse(await readFile(sarifPath!, "utf8")) as {
    version?: string;
    runs?: Array<{ properties?: { not_full_sast?: boolean } }>;
  };
  expect(sarifBody.version).toBe("2.1.0");
  expect(sarifBody.runs?.[0]?.properties?.not_full_sast).toBe(true);

  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export PDF", exact: true }).click(),
  ]);
  expect(pdfDownload.suggestedFilename()).toMatch(/^leknowde-supply-chain-.*\.pdf$/);
  const pdfPath = await pdfDownload.path();
  expect(pdfPath).toBeTruthy();
  const pdfHead = (await readFile(pdfPath!)).subarray(0, 4).toString("utf8");
  expect(pdfHead).toBe("%PDF");
});

test("advisory import, replace, delete, history and format work from the UI", async ({ page }) => {
  test.skip(!SUPPLY_READY, "Set LK_E2E_SUPPLY_REPO_ID to run the supply-chain depth spec.");
  test.slow();
  await signIn(page);
  await page.goto(`/app/repositories/${SUPPLY_REPOSITORY_ID}/dependencies`, {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByText("Imported advisory records", { exact: true })).toBeVisible();
  await page.locator("summary", { hasText: "Import or replace advisory records (JSON)" }).click();

  await page.getByRole("button", { name: "Show accepted format", exact: true }).click();
  await expect(page.getByText("Accepted advisory format", { exact: true })).toBeVisible();
  await expect(page.getByText(/Max records 500/)).toBeVisible();

  const textarea = page.locator("#advisory-import");
  await textarea.fill(
    JSON.stringify([
      {
        advisory_id: "SMOKE-E2E-ADV",
        ecosystem: "npm",
        package_name: "left-pad",
        summary: "Browser regression fixture advisory",
        severity: "high",
        affected_versions: "<1.4.0",
        fixed_version: "1.4.0",
      },
    ]),
  );
  await page.getByRole("button", { name: "Import advisories", exact: true }).click();
  await expect(page.getByText(/Imported 1 record\./)).toBeVisible();
  await expect(page.getByRole("cell", { name: "SMOKE-E2E-ADV", exact: true })).toBeVisible();
  await expect(page.getByText(/1 matched record from 1 imported/)).toBeVisible();

  await page.getByRole("button", { name: "Import mode: upserts by record", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Replace mode: replaces the full set", exact: true }),
  ).toBeVisible();
  await textarea.fill(
    JSON.stringify([
      {
        advisory_id: "SMOKE-E2E-ADV-2",
        ecosystem: "npm",
        package_name: "left-pad",
        summary: "Replacement browser regression fixture",
        severity: "medium",
        affected_versions: "=1.3.0",
      },
    ]),
  );
  await page.getByRole("button", { name: "Replace advisory set", exact: true }).click();
  await expect(page.getByText(/Replaced the advisory set with 1 record\./)).toBeVisible();
  await expect(page.getByRole("cell", { name: "SMOKE-E2E-ADV-2", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "SMOKE-E2E-ADV", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Delete advisory SMOKE-E2E-ADV-2" }).click();
  await expect(page.getByRole("cell", { name: "SMOKE-E2E-ADV-2", exact: true })).toHaveCount(0);
  await expect(page.getByText(/No advisory records have been imported/)).toBeVisible();

  await page.locator("summary", { hasText: "Advisory change history" }).click();
  const historySection = page.locator("details", { hasText: "Advisory change history" }).first();
  await expect(historySection.getByText("import", { exact: true }).first()).toBeVisible();
  await expect(historySection.getByText("replace", { exact: true }).first()).toBeVisible();
  await expect(historySection.getByText("delete", { exact: true }).first()).toBeVisible();
});

test.describe("depth panels on a narrow viewport", () => {
  test.use({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });

  test("assistant and supply-chain pages do not overflow horizontally", async ({ page }) => {
    test.skip(!SUPPLY_READY, "Set LK_E2E_SUPPLY_REPO_ID to run the narrow-viewport depth spec.");
    test.slow();
    await signIn(page);

    await page.goto(`/app/repositories/${REPOSITORY_ID}/assistant`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByText("Repository assistant", { exact: true }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const capabilitySummary = page.locator("summary", { hasText: "capabilities & limits" });
    await capabilitySummary.click();
    await expect(page.getByText("Cannot do", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.goto(`/app/repositories/${SUPPLY_REPOSITORY_ID}/dependencies`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByText("SBOM and licence inventory", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.locator("summary", { hasText: "Import or replace advisory records (JSON)" }).click();
    await page.getByRole("button", { name: "Show accepted format", exact: true }).click();
    await expect(page.getByText("Accepted advisory format", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
