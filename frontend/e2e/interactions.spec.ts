import { expect, test } from "@playwright/test";

import { CREDENTIALS_READY, EMAIL, REPOSITORY_ID, repoPath, signIn } from "./support";

test.skip(
  !CREDENTIALS_READY,
  "Set LK_E2E_EMAIL, LK_E2E_PASSWORD and LK_E2E_REPO_ID, then start the stack. See e2e/README.md.",
);

test("signs in through the real cookie flow", async ({ page }) => {
  test.skip(!EMAIL, "No seeded account configured.");
  await signIn(page);
  await expect(page.getByRole("link", { name: "Dashboard" }).first()).toBeVisible();
});

test("destructive guardrail delete uses an accessible alertdialog", async ({ page }) => {
  await signIn(page);
  await repoPath(page, "guardrails");
  const deleteButton = page.getByRole("button", { name: "Delete", exact: true }).first();
  await expect(deleteButton).toBeVisible();
  await deleteButton.click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-labelledby", /.+/);
  await expect(dialog).toHaveAttribute("aria-modal", "true");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(deleteButton).toBeVisible();
});

test("command palette traps focus and closes on Escape", async ({ page }) => {
  await signIn(page);
  await page.goto("/app", { waitUntil: "domcontentloaded" });
  await page.keyboard.press("Control+k");

  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press("Tab");
  }
  const inside = await page.evaluate(
    () => Boolean(document.activeElement?.closest('[role="dialog"][aria-modal="true"]')),
  );
  expect(inside).toBe(true);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("user menu supports arrow keys and restores focus", async ({ page }) => {
  await signIn(page);
  await page.goto("/app", { waitUntil: "domcontentloaded" });
  const trigger = page.locator('button[aria-haspopup="menu"]').first();
  await trigger.focus();
  await page.keyboard.press("ArrowDown");

  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const role = await page.evaluate(
    () => document.activeElement?.getAttribute("role") ?? "",
  );
  expect(role.startsWith("menuitem")).toBe(true);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  const returned = await page.evaluate(
    () => Boolean(document.activeElement?.closest('button[aria-haspopup="menu"]')),
  );
  expect(returned).toBe(true);
});

test("repository section menu supports roving arrow focus", async ({ page }) => {
  await signIn(page);
  await page.goto(`/app/repositories/${REPOSITORY_ID}`, { waitUntil: "domcontentloaded" });
  const trigger = page.locator(
    'nav[aria-label="Repository sections"] button[aria-controls="repo-section-menu"]',
  );
  await expect(trigger).toBeVisible();
  await trigger.focus();
  await page.keyboard.press("ArrowDown");

  const menu = page.locator("#repo-section-menu");
  await expect(menu).toBeVisible();
  const items = menu.locator("[data-repo-menu-item]");
  await expect(items.first()).toBeFocused();

  await page.keyboard.press("ArrowDown");
  let focusedIndex = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll<HTMLElement>("[data-repo-menu-item]"));
    return links.indexOf(document.activeElement as HTMLElement);
  });
  expect(focusedIndex).toBe(1);

  await page.keyboard.press("End");
  focusedIndex = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll<HTMLElement>("[data-repo-menu-item]"));
    return links.indexOf(document.activeElement as HTMLElement);
  });
  expect(focusedIndex).toBe((await items.count()) - 1);

  await page.keyboard.press("Home");
  await expect(items.first()).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("guardrail policy and run deep links restore the same state", async ({ page }) => {
  await signIn(page);
  const response = await page.request.get(
    `/api/lk/repositories/${REPOSITORY_ID}/policies`,
  );
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as {
    policies?: Array<{
      id: string;
      latest_run?: { id: string; commit_sha: string } | null;
    }>;
  };
  const policy = body.policies?.find((item) => item.latest_run) ?? body.policies?.[0];
  test.skip(!policy?.latest_run?.id, "The seeded repository has no stored guardrail run.");

  const run = policy!.latest_run!;
  await page.goto(
    `/app/repositories/${REPOSITORY_ID}/guardrails?policy=${policy!.id}&run=${run.id}`,
    { waitUntil: "domcontentloaded" },
  );

  await expect(page.getByText("Run result", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`policy=${policy!.id}`));
  await expect(page).toHaveURL(new RegExp(`run=${run.id}`));
  const short = run.commit_sha ? run.commit_sha.slice(0, 7) : "working";
  await expect(page.getByText(short, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Compare runs", { exact: true })).toBeVisible();
});

test("README editor guards unsaved About edits on navigation", async ({ page }) => {
  await signIn(page);
  await repoPath(page, "readme");
  const description = page.locator("textarea").first();
  await expect(description).toBeVisible();
  const original = await description.inputValue();
  await description.fill(`${original} (regression check)`);

  await page.getByRole("link", { name: "Overview", exact: true }).first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/unsaved/i);

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/repositories/${REPOSITORY_ID}/readme`));

  await description.fill(original);
});

test("an entry deep link pages the ledger until the row is found", async ({ page }) => {
  test.slow();
  await signIn(page);

  const logs = Array.from({ length: 500 }, (_, index) => ({
    id: `audit-${index}`,
    action: index % 2 === 0 ? "auth.login" : "repository.index",
    target_type: index % 3 === 0 ? "repository" : "user",
    target_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    actor_email: "regression@example.com",
    metadata: JSON.stringify({ sequence: index }),
    ip: "127.0.0.1",
    created_at: new Date(Date.now() - index * 60_000).toISOString(),
    entry_hash: `hash-${index}`,
  }));

  await page.route("**/api/lk/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/export") || url.pathname.endsWith("/verify")) {
      await route.continue();
      return;
    }
    const cursor = url.searchParams.get("cursor");
    const start = cursor === "page-2" ? 300 : cursor === "page-1" ? 150 : 0;
    const end = Math.min(logs.length, start + 150);
    const next = end < logs.length ? `page-${end / 150}` : "";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        logs: logs.slice(start, end),
        total: logs.length,
        next,
        actions: ["auth.login", "repository.index"],
        target_types: ["user", "repository"],
      }),
    });
  });

  await page.goto("/app/audit?entry=audit-420", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#audit-audit-420")).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText(/windowed ·/)).toBeVisible();
  await expect(page.getByText(/not among the/)).toHaveCount(0);

  /* An entry that does not exist must say so, not leave a blank anchor. */
  await page.goto("/app/audit?entry=missing-entry", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/not among the \d+ most recent/)).toBeVisible({ timeout: 25_000 });
});

test("command palette navigation also respects unsaved edits", async ({ page }) => {
  await signIn(page);
  await repoPath(page, "readme");
  const description = page.locator("textarea").first();
  await expect(description).toBeVisible();
  const original = await description.inputValue();
  await description.fill(`${original} (palette check)`);

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await page.getByRole("combobox", { name: "Search or command" }).fill("Dashboard");
  await page.getByRole("option", { name: "Dashboard", exact: true }).click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/unsaved/i);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/repositories/${REPOSITORY_ID}/readme`));

  await description.fill(original);
});

test("audit table windows large result sets and still reaches the last row", async ({ page }) => {
  test.slow();
  await signIn(page);

  const logs = Array.from({ length: 500 }, (_, index) => ({
    id: `audit-${index}`,
    action: index % 2 === 0 ? "auth.login" : "repository.index",
    target_type: index % 3 === 0 ? "repository" : "user",
    target_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    actor_email: "regression@example.com",
    metadata: JSON.stringify({ sequence: index }),
    ip: "127.0.0.1",
    created_at: new Date(Date.now() - index * 60_000).toISOString(),
    entry_hash: `hash-${index}`,
  }));

  await page.route("**/api/lk/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/export") || url.pathname.endsWith("/verify")) {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        logs,
        total: logs.length,
        next: "",
        actions: ["auth.login", "repository.index"],
        target_types: ["user", "repository"],
      }),
    });
  });

  await page.goto("/app/audit", { waitUntil: "domcontentloaded" });
  // The table writes its sort state to the URL after hydration; waiting for
  // that marker keeps the filter keystrokes from landing on server markup.
  await expect(page).toHaveURL(/sort=/);
  await page.getByLabel("Search audit events").fill("regression");
  await expect(page.getByText(/500 loaded · 500 matching/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/windowed ·/)).toBeVisible();

  const rendered = await page.locator('tr[id^="audit-"]').count();
  expect(rendered).toBeLessThan(200);
  expect(rendered).toBeGreaterThan(5);

  const scroller = page.locator("table.ledger").locator("..");
  await scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(page.locator("#audit-audit-499")).toBeVisible();
});
