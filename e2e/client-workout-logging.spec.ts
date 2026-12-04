import { test, expect } from "@playwright/test";
import { CLIENT, COACH } from "./credentials";
import { signInAs, userId } from "./db";

test.use({ storageState: CLIENT.storageState });

type Page = import("@playwright/test").Page;

/** Home → workout preview → "Begin workout" → the logger. */
async function beginWorkout(page: Page, name: RegExp) {
  await page.goto("/client");
  await page.getByRole("link", { name }).click();
  await page.getByRole("link", { name: /begin workout/i }).click();
  await expect(page).toHaveURL(/\/client\/workout\/[0-9a-f-]{36}\/start$/);
}

/**
 * Delete Sarah's unfinished workouts. Ticking a set autosaves a draft, which
 * the next test would otherwise resume.
 */
async function clearDrafts() {
  const db = await signInAs(CLIENT.email, CLIENT.password);
  await db.from("workout_logs").delete().eq("client_id", await userId(db)).eq("status", "in_progress");
}

/** Sarah's in_progress log for Workout A, once its draft has saved. */
async function waitForDraft() {
  const db = await signInAs(CLIENT.email, CLIENT.password);
  const id = await userId(db);
  let row: { id: string; draft: unknown } | null = null;
  await expect
    .poll(async () => {
      const { data } = await db
        .from("workout_logs")
        .select("id, draft")
        .eq("client_id", id)
        .eq("status", "in_progress")
        .maybeSingle();
      row = data;
      return Boolean(data?.draft);
    })
    .toBe(true);
  return row!;
}

/** Cards start collapsed; open one by name and return its locator. */
async function openExercise(page: Page, name: string) {
  const card = page.getByTestId("exercise-card").filter({ hasText: name });
  await card.getByTestId("exercise-toggle").click();
  await expect(card.getByTestId("set-btn").first()).toBeVisible();
  return card;
}

test.describe("Client — workout logging", () => {
  test.afterEach(clearDrafts);

  test.beforeEach(async ({ page }) => {
    await clearDrafts();
    await beginWorkout(page, /Workout A — Lower Focus/);
    await expect(page.getByRole("heading", { name: "Workout A — Lower Focus" })).toBeVisible();
  });

  test("shows workout name and exercise count", async ({ page }) => {
    await expect(page.getByText("4 exercises")).toBeVisible();
  });


  test("lists all exercises", async ({ page }) => {
    const cards = page.getByTestId("exercise-card");
    await expect(cards).toHaveCount(4);
    await expect(cards.filter({ hasText: "Goblet Squat" })).toBeVisible();
    await expect(cards.filter({ hasText: "Romanian Deadlift" })).toBeVisible();
    await expect(cards.filter({ hasText: "Hip Thrust" })).toBeVisible();
    await expect(cards.filter({ hasText: "Walking Lunges" })).toBeVisible();
  });

  test("exercises start collapsed and open on tap", async ({ page }) => {
    await expect(page.getByTestId("exercise-card")).toHaveCount(4);
    await expect(page.getByTestId("set-btn")).toHaveCount(0);
    const card = await openExercise(page, "Goblet Squat");
    await expect(card.getByTestId("set-btn")).toHaveCount(3);
    await card.getByTestId("exercise-toggle").click();
    await expect(card.getByTestId("set-btn")).toHaveCount(0);
  });

  test("completed exercises sink below the ones still to do", async ({ page }) => {
    const names = () => page.getByTestId("exercise-card").locator("p.font-semibold").allInnerTexts();
    expect(await names()).toEqual(["Goblet Squat", "Romanian Deadlift", "Hip Thrust", "Walking Lunges"]);

    await page
      .getByTestId("exercise-card")
      .filter({ hasText: "Goblet Squat" })
      .getByTestId("exercise-done-btn")
      .click();
    expect(await names()).toEqual(["Romanian Deadlift", "Hip Thrust", "Walking Lunges", "Goblet Squat"]);
    await expect(page.getByTestId("exercise-progress")).toHaveText("· 1 of 4 done");

    // Clearing it puts it back in programme order.
    await page
      .getByTestId("exercise-card")
      .filter({ hasText: "Goblet Squat" })
      .getByTestId("exercise-done-btn")
      .click();
    expect(await names()).toEqual(["Goblet Squat", "Romanian Deadlift", "Hip Thrust", "Walking Lunges"]);
  });

  test("shows previous performance hint for logged exercise", async ({ page }) => {
    // Sarah has a seeded completed log for this workout
    const card = await openExercise(page, "Goblet Squat");
    await expect(card.getByText(/last session/i)).toBeVisible();
  });

  test("Prev. per set comes from the newest log that has it, in any workout", async ({ page }) => {
    // Two logs dated in the future so they are the newest whatever earlier
    // runs left behind, and outside this workout (as after a programme
    // re-assignment). The newer one skips Goblet Squat and does only set 1
    // of the deadlift.
    const db = await signInAs(CLIENT.email, CLIENT.password);
    const clientId = await userId(db);
    const { data: exercises } = await db
      .from("exercises")
      .select("id, name")
      .in("name", ["Goblet Squat", "Romanian Deadlift"]);
    const idOf = (name: string) => exercises!.find((e) => e.name === name)!.id;
    const hoursAhead = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

    async function addLog(loggedAt: string, sets: Record<string, [number, number][]>) {
      const { data: log } = await db
        .from("workout_logs")
        .insert({
          client_id: clientId,
          workout_name: "E2E Other Workout",
          programme_name: "E2E",
          status: "completed",
          logged_at: loggedAt,
        })
        .select("id")
        .single();
      for (const [name, rows] of Object.entries(sets)) {
        const { data: exLog } = await db
          .from("exercise_logs")
          .insert({ workout_log_id: log!.id, exercise_id: idOf(name), exercise_name: name })
          .select("id")
          .single();
        await db.from("set_logs").insert(
          rows.map(([setNumber, weightKg]) => ({
            exercise_log_id: exLog!.id,
            set_number: setNumber,
            reps: 8,
            weight_kg: weightKg,
          }))
        );
      }
      return log!.id;
    }

    const older = await addLog(hoursAhead(1), {
      "Goblet Squat": [[1, 16], [2, 16], [3, 18]],
      "Romanian Deadlift": [[1, 40], [2, 40], [3, 42.5]],
    });
    const newer = await addLog(hoursAhead(2), { "Romanian Deadlift": [[1, 45]] });
    try {
      await page.reload();
      const squat = await openExercise(page, "Goblet Squat");
      await expect(squat.getByTestId("set-prev")).toHaveText(["16kg", "16kg", "18kg"]);
      const deadlift = await openExercise(page, "Romanian Deadlift");
      await expect(deadlift.getByTestId("set-prev")).toHaveText(["45kg", "40kg", "42.5kg"]);
      // The hint still describes one real session: the newest.
      await expect(deadlift.getByText(/last session/i)).toContainText("45");
      await expect(deadlift.getByText(/last session/i)).not.toContainText("42.5");
    } finally {
      await db.from("workout_logs").delete().in("id", [older, newer]);
    }
  });

  test("set inputs accept weight and reps", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    const weightInputs = card.locator('input[type="number"]');
    await weightInputs.first().fill("20");
    await expect(weightInputs.first()).toHaveValue("20");
  });

  test("marking a set as done toggles completion state", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    const firstSetBtn = card.getByTestId("set-btn").first();
    await firstSetBtn.click();
    await expect(firstSetBtn).toHaveText("✓");
  });

  test("'need an alternative?' expands alternatives list", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    await card.getByText(/need an alternative/i).click();
    await expect(card.getByText("Leg Press")).toBeVisible();
    await expect(card.getByText("Bulgarian Split Squat")).toBeVisible();
  });

  test("finishing with exercises left asks for confirmation first", async ({ page }) => {
    const completeBtn = page.getByRole("button", { name: /complete workout/i });
    await expect(completeBtn).toBeEnabled();

    // Nothing done: the sheet explains and "Keep going" dismisses it.
    await completeBtn.click();
    const sheet = page.getByTestId("complete-confirm");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(/haven't completed all your exercises/i)).toBeVisible();
    await expect(sheet.getByText(/nothing is marked done yet/i)).toBeVisible();
    await sheet.getByRole("button", { name: /keep going/i }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/start$/);

    // Partially done: the count is spelled out, and confirming saves.
    await page
      .getByTestId("exercise-card")
      .filter({ hasText: "Goblet Squat" })
      .getByTestId("exercise-done-btn")
      .click();
    await completeBtn.click();
    await expect(sheet.getByText("1 of 4 exercises are done.")).toBeVisible();
    await sheet.getByRole("button", { name: /yes, finish workout/i }).click();
    await expect(page).toHaveURL("/client");
    // The freshly saved workout shows up in recent logs
    await expect(page.getByRole("heading", { name: "Recent Workouts" })).toBeVisible();
    await expect(page.getByText("Workout A — Lower Focus").first()).toBeVisible();
  });

  test("finishing with every exercise done saves without asking", async ({ page }) => {
    // Done cards sink to the bottom, so the next to-do card is always first.
    for (let i = 1; i <= 4; i++) {
      await page.getByTestId("exercise-done-btn").first().click();
      await expect(page.getByTestId("exercise-progress")).toHaveText(`· ${i} of 4 done`);
    }

    await page.getByRole("button", { name: /complete workout/i }).click();
    await expect(page.getByTestId("complete-confirm")).toHaveCount(0);
    await expect(page).toHaveURL("/client");
  });

  test("progress survives a reload and Start over clears it", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    await card.getByLabel("Set 1 weight").fill("21");
    await card.getByTestId("set-btn").first().click();
    const draft = await waitForDraft();

    await page.reload();
    await expect(page.getByTestId("resumed-banner")).toBeVisible();
    const resumed = await openExercise(page, "Goblet Squat");
    await expect(resumed.getByTestId("set-btn").first()).toHaveText("✓");
    await expect(resumed.getByLabel("Set 1 weight")).toHaveValue("21");
    // The home page flags the unfinished workout.
    await page.goto("/client");
    await expect(page.getByText("In progress").first()).toBeVisible();

    await page.goBack();
    await page.getByTestId("resumed-banner").getByRole("button", { name: /start over/i }).click();
    await expect(page.getByTestId("resumed-banner")).toHaveCount(0);
    const fresh = await openExercise(page, "Goblet Squat");
    await expect(fresh.getByTestId("set-btn").first()).toHaveText("1");
    const db = await signInAs(CLIENT.email, CLIENT.password);
    await expect
      .poll(async () => (await db.from("workout_logs").select("id").eq("id", draft.id)).data?.length)
      .toBe(0);
  });

  test("completing a resumed workout finishes the same log", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    await card.getByTestId("set-btn").first().click();
    const draft = await waitForDraft();

    await page.reload();
    await page.getByRole("button", { name: /complete workout/i }).click();
    await page.getByTestId("complete-confirm").getByRole("button", { name: /yes, finish workout/i }).click();
    await expect(page).toHaveURL("/client");

    const db = await signInAs(CLIENT.email, CLIENT.password);
    const { data } = await db
      .from("workout_logs")
      .select("status, draft, exercise_logs(set_logs(set_number))")
      .eq("id", draft.id)
      .single();
    expect(data).toEqual({
      status: "completed",
      draft: null,
      exercise_logs: [{ set_logs: [{ set_number: 1 }] }],
    });
  });

  test("an extra set can be added, removed, and survives a reload", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    await expect(card.getByTestId("set-btn")).toHaveCount(3);
    // Only sets the client added can be taken away.
    await expect(card.getByTestId("remove-set-btn")).toHaveCount(0);

    await card.getByRole("button", { name: "+ Add set" }).click();
    await card.getByRole("button", { name: "+ Add set" }).click();
    await expect(card.getByTestId("set-btn")).toHaveText(["1", "2", "3", "4", "5"]);
    await card.getByRole("button", { name: "Remove extra set" }).click();
    await expect(card.getByTestId("set-btn")).toHaveCount(4);
    await expect(card.getByTestId("remove-set-btn")).toBeVisible();

    await card.getByLabel("Set 4 weight").fill("23");
    await card.getByTestId("set-btn").nth(3).click();
    await waitForDraft();

    await page.reload();
    await expect(page.getByTestId("resumed-banner")).toBeVisible();
    const resumed = await openExercise(page, "Goblet Squat");
    await expect(resumed.getByTestId("set-btn")).toHaveText(["1", "2", "3", "✓"]);
    await expect(resumed.getByLabel("Set 4 weight")).toHaveValue("23");
  });

  test("a completed extra set is saved as its own set", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    await card.getByRole("button", { name: "+ Add set" }).click();
    await card.getByLabel("Set 4 weight").fill("24");
    await card.getByLabel("Set 4 reps").fill("6");
    await card.getByTestId("exercise-done-btn").click();
    await expect(card.getByTestId("set-btn")).toHaveText(["✓", "✓", "✓", "✓"]);
    await page.getByRole("button", { name: /complete workout/i }).click();
    await page.getByTestId("complete-confirm").getByRole("button", { name: /yes, finish workout/i }).click();
    await expect(page).toHaveURL("/client");

    const db = await signInAs(CLIENT.email, CLIENT.password);
    const { data } = await db
      .from("workout_logs")
      .select("id, exercise_logs(exercise_name, set_logs(set_number, reps, weight_kg))")
      .eq("client_id", await userId(db))
      .eq("status", "completed")
      // Ignore any future-dated logs another test may have left behind.
      .lte("logged_at", new Date(Date.now() + 60_000).toISOString())
      .order("logged_at", { ascending: false })
      .limit(1)
      .single();
    try {
      const sets = [...data!.exercise_logs[0].set_logs].sort((a, b) => a.set_number - b.set_number);
      expect(data!.exercise_logs[0].exercise_name).toBe("Goblet Squat");
      expect(sets.map((s) => s.set_number)).toEqual([1, 2, 3, 4]);
      expect(sets[3]).toMatchObject({ reps: 6, weight_kg: 24 });
    } finally {
      // Keep set 4 out of the Prev. column for other tests.
      await db.from("workout_logs").delete().eq("id", data!.id);
    }
  });

  test("back link returns to client workouts", async ({ page }) => {
    await page.getByRole("link", { name: /back/i }).click();
    await expect(page).toHaveURL("/client");
  });
});

// Tapping a workout on the home page opens a preview of the whole session
// first; the logger only starts from "Begin workout".
test.describe("Client — workout preview", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/client");
    await page.getByRole("link", { name: /Workout A — Lower Focus/ }).click();
    await expect(page).toHaveURL(/\/client\/workout\/[0-9a-f-]{36}$/);
  });

  test("summarises every exercise with sets × reps before starting", async ({ page }) => {
    await expect(page.getByRole("heading", { name: "Workout A — Lower Focus" })).toBeVisible();
    await expect(page.getByText(/4 exercises/)).toBeVisible();
    await expect(page.getByText(/warm up first/i)).toBeVisible();
    await expect(page.getByText("Any order works")).toBeVisible();

    const items = page.getByTestId("exercise-overview-item");
    await expect(items).toHaveCount(4);
    await expect(items.nth(0)).toContainText("Goblet Squat");
    await expect(items.nth(0)).toContainText(/3 × \d+/);
    await expect(items.nth(0)).toContainText(/90s rest/);
    await expect(items.nth(3)).toContainText("Walking Lunges");

    // Nothing is loggable from the preview.
    await expect(page.getByTestId("exercise-card")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /complete workout/i })).toHaveCount(0);
  });

  test("'Begin workout' opens the logger", async ({ page }) => {
    await page.getByRole("link", { name: /begin workout/i }).click();
    await expect(page).toHaveURL(/\/start$/);
    await expect(page.getByRole("heading", { name: "Workout A — Lower Focus" })).toBeVisible();
    await expect(page.getByTestId("exercise-card")).toHaveCount(4);
  });

  test("back link returns to client workouts", async ({ page }) => {
    await page.getByRole("link", { name: /back/i }).click();
    await expect(page).toHaveURL("/client");
  });
});

// Exposure of coach-side data inside the logger: rest times, per-exercise
// coach notes, and technique instructions/video (FR-3.2). The video URL and
// the note are installed via the DB for determinism and restored afterwards.
test.describe("Client — exercise details in the logger", () => {
  const CUE = "Chest up, drive through heels (e2e cue)";
  const VIDEO = "https://www.youtube.com/watch?v=cJUvP_4bNP0";
  let coachDb: import("@supabase/supabase-js").SupabaseClient;
  let rdlId: string;
  let originalVideoUrl: string | null;
  let gobletWorkoutId: string;
  let gobletId: string;

  test.beforeAll(async () => {
    coachDb = await signInAs(COACH.email, COACH.password);

    const { data: rdl } = await coachDb
      .from("exercises")
      .select("id, video_url")
      .eq("name", "Romanian Deadlift")
      .single();
    rdlId = rdl!.id;
    originalVideoUrl = rdl!.video_url;
    await coachDb.from("exercises").update({ video_url: VIDEO }).eq("id", rdlId);

    const { data: sarah } = await coachDb
      .from("profiles")
      .select("assigned_programme_id")
      .eq("email", CLIENT.email)
      .single();
    const { data: workout } = await coachDb
      .from("workouts")
      .select("id")
      .eq("programme_id", sarah!.assigned_programme_id!)
      .eq("name", "Workout A — Lower Focus")
      .single();
    gobletWorkoutId = workout!.id;
    const { data: goblet } = await coachDb
      .from("exercises")
      .select("id")
      .eq("name", "Goblet Squat")
      .single();
    gobletId = goblet!.id;
    await coachDb
      .from("workout_exercises")
      .update({ notes: CUE })
      .eq("workout_id", gobletWorkoutId)
      .eq("exercise_id", gobletId);
  });

  test.afterAll(async () => {
    await coachDb.from("exercises").update({ video_url: originalVideoUrl }).eq("id", rdlId);
    await coachDb
      .from("workout_exercises")
      .update({ notes: null })
      .eq("workout_id", gobletWorkoutId)
      .eq("exercise_id", gobletId);
  });

  test.beforeEach(async ({ page }) => {
    await beginWorkout(page, /Workout A — Lower Focus/);
    await expect(page.getByRole("heading", { name: "Workout A — Lower Focus" })).toBeVisible();
  });

  test("shows the prescribed rest time", async ({ page }) => {
    await expect(page.getByText(/90s rest/).first()).toBeVisible();
    await expect(page.getByText(/60s rest/).first()).toBeVisible();
  });

  test("shows the coach's note for an exercise", async ({ page }) => {
    const card = await openExercise(page, "Goblet Squat");
    await expect(card.getByText("Coach note:")).toBeVisible();
    await expect(card.getByText(CUE)).toBeVisible();
  });

  test("'How to do this' reveals instructions and an embedded video", async ({ page }) => {
    const card = await openExercise(page, "Romanian Deadlift");
    await card.getByRole("button", { name: /how to do this/i }).click();
    await expect(card.getByText(/hinge at hips/i)).toBeVisible();
    const iframe = card.locator("iframe");
    await expect(iframe).toBeVisible();
    await expect(iframe).toHaveAttribute(
      "src",
      "https://www.youtube.com/embed/cJUvP_4bNP0?rel=0&modestbranding=1"
    );
  });

  test("an exercise without a video shows instructions only", async ({ page }) => {
    const card = await openExercise(page, "Hip Thrust");
    await card.getByRole("button", { name: /how to do this/i }).click();
    await expect(card.getByText(/shoulders on bench/i)).toBeVisible();
    await expect(card.locator("iframe")).toHaveCount(0);
  });
});

test.describe("Client — whole-exercise completion and bodyweight exercises", () => {
  test("the header circle completes and clears every set of an exercise", async ({ page }) => {
    await beginWorkout(page, /Workout A — Lower Focus/);
    const card = await openExercise(page, "Goblet Squat");

    await card.getByTestId("exercise-done-btn").click();
    const setBtns = card.getByTestId("set-btn");
    const count = await setBtns.count();
    for (let i = 0; i < count; i++) await expect(setBtns.nth(i)).toHaveText("✓");

    await card.getByTestId("exercise-done-btn").click();
    for (let i = 0; i < count; i++) await expect(setBtns.nth(i)).not.toHaveText("✓");
  });

  test("a bodyweight exercise hides all weight fields", async ({ page }) => {
    // Pull Up is seeded with requires_weight = false; it lives in Workout B.
    await beginWorkout(page, /Workout B — Upper Focus/);

    const pullUp = await openExercise(page, "Pull Up");
    await expect(pullUp.getByLabel(/reps/i)).toHaveCount(3);
    await expect(pullUp.getByLabel(/weight/i)).toHaveCount(0);

    // A weighted exercise in the same workout still has its weight inputs.
    const bench = await openExercise(page, "Dumbbell Bench Press");
    await expect(bench.getByLabel(/weight/i).first()).toBeVisible();
  });

  test("logging a bodyweight exercise records reps-only history", async ({ page }) => {
    await beginWorkout(page, /Workout B — Upper Focus/);

    const pullUp = page.getByTestId("exercise-card").filter({ hasText: "Pull Up" });
    await pullUp.getByTestId("exercise-done-btn").click();
    await page.getByRole("button", { name: /complete workout/i }).click();
    // Only one exercise is done, so finishing asks first.
    await page.getByRole("button", { name: /yes, finish workout/i }).click();
    await expect(page).toHaveURL("/client");

    // The home history shows reps-only chips (no "kg ×") for these sets.
    await expect(page.getByText(/^\d+ reps$/).first()).toBeVisible();
  });
});
