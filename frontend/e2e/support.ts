import { expect, type Page } from "@playwright/test";

export const BASE_URL = process.env.LK_E2E_BASE_URL ?? "http://localhost:3001";
export const EMAIL = process.env.LK_E2E_EMAIL ?? "";
export const PASSWORD = process.env.LK_E2E_PASSWORD ?? "";
export const REPOSITORY_ID = process.env.LK_E2E_REPO_ID ?? "";
export const SUPPLY_REPOSITORY_ID = process.env.LK_E2E_SUPPLY_REPO_ID ?? "";
export const CREDENTIALS_READY = Boolean(EMAIL && PASSWORD && REPOSITORY_ID);
export const SUPPLY_READY = Boolean(CREDENTIALS_READY && SUPPLY_REPOSITORY_ID);

/**
 * Sign in with the seeded account and wait until the app shell is on screen.
 * The suite deliberately uses the real cookie flow, not a forged token.
 */
export async function signIn(page: Page) {
  await page.goto("/login", { waitUntil: "load" });
  /* Wait for hydration: a submit before React attaches would be a native GET. */
  await page.waitForTimeout(800);
  await page.locator("#email").fill(EMAIL);
  await page.locator("#password").fill(PASSWORD);
  await expect(page.locator("#email")).toHaveValue(EMAIL);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/app(?:\/|$)/, { timeout: 60_000 });
}

/** Open a repository section for the seeded repository. */
export async function repoPath(page: Page, section: string) {
  await page.goto(`/app/repositories/${REPOSITORY_ID}/${section}`, {
    waitUntil: "domcontentloaded",
  });
}
