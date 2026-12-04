import { test, expect, type Page } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CLIENT, COACH } from "./credentials";
import { signInAs, userId } from "./db";

// Older workouts stay reachable: both the client's Progress page and the
// coach's client page offer "Show older workouts" until the whole history is
// listed. Logs are back-dated to 2020 so they sort below everything else of
// Sarah's and don't disturb tests that look at her latest workouts.

const MARKER = `e2e history ${Date.now()}`;
// More than either page shows up front, so the button must appear.
const OLD_LOG_COUNT = 6;
const OLDEST = `${MARKER} 1`;

let sarahDb: SupabaseClient;
let sarahId: string;

test.beforeAll(async () => {
  sarahDb = await signInAs(CLIENT.email, CLIENT.password);
  sarahId = await userId(sarahDb);
  const { error } = await sarahDb.from("workout_logs").insert(
    Array.from({ length: OLD_LOG_COUNT }, (_, i) => ({
      client_id: sarahId,
      workout_name: `${MARKER} ${i + 1}`,
      programme_name: "E2E",
      status: "completed",
      logged_at: `2020-01-0${i + 1}T09:00:00Z`,
    }))
  );
  if (error) throw error;
});

test.afterAll(async () => {
  await sarahDb.from("workout_logs").delete().eq("client_id", sarahId).like("workout_name", `${MARKER}%`);
});

async function showWholeHistory(page: Page) {
  const button = page.getByRole("link", { name: "Show older workouts" });
  await expect(button).toBeVisible();
  // Each click adds a page of older workouts; stop once the oldest is in.
  for (let i = 0; i < 50 && (await page.getByText(OLDEST, { exact: true }).count()) === 0; i++) {
    const before = page.url();
    await button.click();
    await expect(page).not.toHaveURL(before);
  }
  await expect(page.getByText(OLDEST, { exact: true })).toBeVisible();
  await expect(button).toHaveCount(0);
}

test.describe("client", () => {
  test.use({ storageState: CLIENT.storageState });

  test("can page back through older workouts on the progress page", async ({ page }) => {
    await page.goto("/client/progress");
    await expect(page.getByRole("heading", { name: "Strength Progress" })).toBeVisible();
    await expect(page.getByText(OLDEST, { exact: true })).toHaveCount(0);
    await showWholeHistory(page);
  });
});

test.describe("coach", () => {
  test.use({ storageState: COACH.storageState });

  test("can page back through a client's older workouts", async ({ page }) => {
    await page.goto(`/coach/clients/${sarahId}`);
    await expect(page.getByRole("heading", { name: "Recent Workouts" })).toBeVisible();
    await expect(page.getByText(OLDEST, { exact: true })).toHaveCount(0);
    await showWholeHistory(page);
  });
});
