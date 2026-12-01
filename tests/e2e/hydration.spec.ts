import { expect, test } from "@playwright/test";
import { asActor } from "./helpers";

for (const timezoneId of ["America/Indiana/Indianapolis", "Pacific/Auckland"]) {
  test.describe(`hydration in ${timezoneId}`, () => {
    test.use({ timezoneId });
    for (const actor of ["bryan", "kyle", "viewer"] as const) {
      for (const width of [1440, 390]) {
        test(`${actor} can load, reload and navigate at ${width}px without hydration errors`, async ({ page }) => {
          const errors: string[] = [];
          page.on("pageerror", error => errors.push(error.message));
          page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
          await page.setViewportSize({ width, height: 1000 });
          await asActor(page.request, actor);
          for (let pass = 0; pass < 2; pass++) {
            const response = pass === 0 ? await page.goto("/") : await page.reload();
            expect(response?.status()).toBe(200);
            // Keep real server rendering: hiding the mismatch with client-only rendering is not a fix.
            expect(await response!.text()).toContain('class="app-shell"');
            await expect(page.locator(".app-shell")).toBeVisible();
            if (width === 1440) await expect(page.getByLabel("Month workload calendar")).toBeVisible();
            if (width === 390) await page.getByRole("button", { name: "Open navigation", exact: true }).click();
            await page.getByRole("button", { name: "All work", exact: true }).click();
            await expect(page.getByRole("heading", { name: "Everything on the plate.", exact: true })).toBeVisible();
          }
          expect(errors).toEqual([]);
        });
      }
    }
  });
}
