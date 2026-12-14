import { test, expect } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CROSS_ROLE_CLIENT } from "./credentials";
import { signInAs, userId } from "./db";
import { startOfTrainingWeek } from "../src/lib/week";

// Issue #7: weekly progress on the client home page covers Monday–Sunday and
// resets every Monday. A workout finished late last Sunday must show as not
// done (and not counted), while one finished this week is done. Uses Emma,
// who has no seeded logs; we delete what we create.

test.use({ storageState: { cookies: [], origins: [] } });

const MARKER = `e2e weekly reset ${Date.now()}`;

let emmaDb: SupabaseClient;
let emmaId: string;

test.beforeAll(async () => {
  emmaDb = await signInAs(CROSS_ROLE_CLIENT.email, CROSS_ROLE_CLIENT.password);
  emmaId = await userId(emmaDb);
});

test.afterAll(async () => {
  await emmaDb.from("workout_logs").delete().eq("client_id", emmaId).like("programme_name", `${MARKER}%`);
});

test("weekly progress only counts workouts since Monday", async ({ page }) => {
  const { data: profile } = await emmaDb
    .from("profiles")
    .select("assigned_programme_id")
    .eq("id", emmaId)
    .single();
  const { data: workouts } = await emmaDb
    .from("workouts")
    .select("id, name, order_num")
    .eq("programme_id", profile!.assigned_programme_id)
    .order("order_num");
  expect(workouts!.length).toBeGreaterThanOrEqual(2);
  const [lastWeekWorkout, thisWeekWorkout] = workouts!;

  // One hour before this week's Monday 00:00 = late last Sunday.
  const lastSunday = new Date(startOfTrainingWeek().getTime() - 60 * 60 * 1000);
  const { error } = await emmaDb.from("workout_logs").insert([
    {
      client_id: emmaId,
      workout_id: lastWeekWorkout.id,
      workout_name: lastWeekWorkout.name,
      programme_name: `${MARKER} last week`,
      status: "completed",
      logged_at: lastSunday.toISOString(),
    },
    {
      client_id: emmaId,
      workout_id: thisWeekWorkout.id,
      workout_name: thisWeekWorkout.name,
      programme_name: `${MARKER} this week`,
      logged_at: new Date().toISOString(),
      status: "completed",
    },
  ]);
  if (error) throw error;

  await page.goto("/login");
  await page.getByLabel("Email").fill(CROSS_ROLE_CLIENT.email);
  await page.getByLabel("Password").fill(CROSS_ROLE_CLIENT.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL("/client");

  await expect(page.getByText("1 workout this week")).toBeVisible();
  const lastWeekCard = page.getByRole("link", { name: new RegExp(lastWeekWorkout.name) });
  const thisWeekCard = page.getByRole("link", { name: new RegExp(thisWeekWorkout.name) });
  await expect(thisWeekCard.getByText("Done", { exact: true })).toBeVisible();
  await expect(lastWeekCard).toBeVisible();
  await expect(lastWeekCard.getByText("Done", { exact: true })).toHaveCount(0);

  // Last week's workout is still kept in the history.
  await page.goto("/client/progress");
  await expect(page.getByText(lastWeekWorkout.name).first()).toBeVisible();
});
