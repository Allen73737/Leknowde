import { expect, test } from "@playwright/test";

test.describe("public mobile header", () => {
  test.use({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });

  test("Escape closes the menu and returns aria-expanded", async ({ page }) => {
    await page.goto("/", { waitUntil: "load" });
    const toggle = page.locator('button[aria-controls="site-mobile-menu"]');
    await expect(toggle).toBeVisible();

    /* The first click can land before React hydrates and be swallowed by the
       server-rendered markup. Retry briefly; the assertion is what matters. */
    await expect(async () => {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
    }).toPass({ intervals: [400, 800, 1_200], timeout: 20_000 });

    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#site-mobile-menu")).toHaveCount(0);
  });
});
