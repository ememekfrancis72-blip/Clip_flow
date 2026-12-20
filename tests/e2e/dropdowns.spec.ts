import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";

const SESSION_COOKIE = "clipflow_session";
const SESSION_TOKEN = "e2e-account-menu-token";
const DB_PATH = process.env.E2E_DATABASE_PATH || "/tmp/clipflow-e2e/clipflow.db";

// A menu may sit at most this far outside an edge.
const EDGE_TOLERANCE = 1;

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  execFileSync(process.execPath, [path.join("tests", "e2e", "seed-account.mjs")], {
    env: { ...process.env, DATABASE_PATH: DB_PATH },
    stdio: "inherit",
  });
});

/**
 * The shared dropdown component (GlassSelect) is used across the app. These
 * checks use the caption preset select on the settings page: it has a long
 * option list, an unavailable option on the free plan and a plain value list
 * right next to it.
 */
async function openSettings(page: Page, width: number) {
  await page.setViewportSize({ width, height: 760 });
  await page.context().addCookies([
    { name: SESSION_COOKIE, value: SESSION_TOKEN, domain: "127.0.0.1", path: "/", httpOnly: true },
  ]);
  await page.goto("/dashboard/settings");
  await page.waitForLoadState("load");
  await expect(page.locator("#caption")).toBeVisible({ timeout: 25_000 });
}

/** Clicks the trigger until the listbox is on screen (covers hydration delay). */
async function openSelect(page: Page, id: string) {
  const trigger = page.locator(`#${id}`);
  const listbox = page.getByRole("listbox");
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") {
      await trigger.click();
    }
    await expect(listbox).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 25_000 });
  return listbox;
}

function edgeOverflow(
  box: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number },
): string | null {
  if (box.x < -EDGE_TOLERANCE) return `left: ${box.x}`;
  if (box.y < -EDGE_TOLERANCE) return `top: ${box.y}`;
  if (box.x + box.width > viewport.width + EDGE_TOLERANCE) return `right: ${box.x + box.width}`;
  if (box.y + box.height > viewport.height + EDGE_TOLERANCE) return `bottom: ${box.y + box.height}`;
  return null;
}

for (const width of [375, 320]) {
  test(`caption preset menu is aligned and inside a ${width}px viewport`, async ({ page }) => {
    await openSettings(page, width);
    const listbox = await openSelect(page, "caption");
    const viewport = page.viewportSize()!;

    const box = (await listbox.boundingBox())!;
    expect(edgeOverflow(box, viewport)).toBeNull();
    expect(box.width).toBeLessThanOrEqual(viewport.width);

    // The menu does not make the page scroll sideways.
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(EDGE_TOLERANCE);

    // One label per row: no explanatory paragraph under any option.
    const options = listbox.getByRole("option");
    await expect(options).toHaveCount(6);

    const rows = await options.evaluateAll((nodes) =>
      nodes.map((node) => {
        const row = node as HTMLElement;
        const label = row.querySelector(".glass-option-label") as HTMLElement | null;
        return {
          height: Math.round(row.getBoundingClientRect().height),
          labelLeft: Math.round(label?.getBoundingClientRect().left ?? 0),
          labelLines: Math.round(
            (label?.getBoundingClientRect().height ?? 0) / (parseFloat(getComputedStyle(row).lineHeight) || 1),
          ),
          clipped: label ? label.scrollWidth - label.clientWidth : 0,
        };
      }),
    );

    // Same row height, same label start x, one line each, nothing clipped.
    expect(new Set(rows.map((row) => row.height)).size).toBe(1);
    expect(rows[0].height).toBeGreaterThanOrEqual(44 - EDGE_TOLERANCE);
    expect(new Set(rows.map((row) => row.labelLeft)).size).toBe(1);
    for (const row of rows) {
      expect(row.labelLines).toBe(1);
      expect(row.clipped).toBeLessThanOrEqual(EDGE_TOLERANCE);
    }
  });
}

test("unavailable option stays readable, does not select, and a normal one does", async ({ page }) => {
  await openSettings(page, 375);
  const listbox = await openSelect(page, "caption");

  const proOption = listbox.getByRole("option", { name: "Podcast" });
  await expect(proOption).toBeDisabled();
  await expect(proOption).toContainText("Pro");

  // Readable, not washed out.
  const opacity = await proOption.evaluate((node) => Number(getComputedStyle(node).opacity));
  expect(opacity).toBeGreaterThan(0.5);

  // A disabled option does not respond to a click.
  const before = (await page.locator("#caption").innerText()).trim();
  await proOption.click({ force: true });
  await expect(listbox).toBeVisible();
  await expect(page.locator("#caption")).toHaveText(before);

  // A normal option selects, updates the trigger and closes the menu.
  await listbox.getByRole("option", { name: "Minimal" }).click();
  await expect(page.locator("#caption")).toHaveText(/Minimal/);
  await expect(listbox).toBeHidden();
});

test("keyboard opens, moves and closes the menu", async ({ page }) => {
  await openSettings(page, 375);
  const trigger = page.locator("#caption");
  await trigger.focus();
  await page.keyboard.press("Enter");

  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(listbox).toBeHidden();
});

test("a plain value list keeps the same row layout", async ({ page }) => {
  await openSettings(page, 375);
  const listbox = await openSelect(page, "position");

  await expect(listbox.getByRole("option")).toHaveCount(3);
  const rows = await listbox.getByRole("option").evaluateAll((nodes) =>
    nodes.map((node) => Math.round((node as HTMLElement).getBoundingClientRect().height)),
  );
  expect(new Set(rows).size).toBe(1);

  const viewport = page.viewportSize()!;
  expect(edgeOverflow((await listbox.boundingBox())!, viewport)).toBeNull();
});

test("menu pops out on open and plays the reverse motion on close", async ({ page }) => {
  await openSettings(page, 375);
  const listbox = await openSelect(page, "caption");

  // Opening runs the shared pop-out animation.
  const opening = await listbox.evaluate((node) => {
    const style = getComputedStyle(node);
    return { name: style.animationName, duration: style.animationDuration };
  });
  expect(opening.name).toBe("menu-pop-in");
  expect(Number.parseFloat(opening.duration)).toBeGreaterThanOrEqual(0.2);

  // Closing keeps the panel mounted for its reverse animation, then removes it.
  await page.keyboard.press("Escape");
  await expect
    .poll(() => listbox.evaluate((node) => getComputedStyle(node).animationName), { timeout: 1_000 })
    .toBe("menu-pop-out");
  await expect(listbox).toHaveClass(/closing/);

  // It finishes instead of vanishing mid-animation.
  await expect(page.getByRole("listbox")).toHaveCount(0, { timeout: 3_000 });
  await expect(page.locator("#caption")).toHaveAttribute("aria-expanded", "false");
});

test("repeated tapping never leaves a stuck menu", async ({ page }) => {
  await openSettings(page, 375);
  const trigger = page.locator("#caption");
  const listbox = page.getByRole("listbox");

  for (let round = 0; round < 3; round += 1) {
    await trigger.click();
    await expect(listbox).toBeVisible();
    await page.keyboard.press("Escape");
  }

  // Re-opening during the close animation cancels the close.
  await trigger.click();
  await expect(listbox).toBeVisible();
  await expect(listbox).not.toHaveClass(/closing/);
  await expect(listbox).toHaveCount(1);
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  // One final close leaves nothing behind.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0, { timeout: 3_000 });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("menus open without animation", async ({ page }) => {
    await openSettings(page, 375);
    const listbox = await openSelect(page, "caption");
    const names = await listbox.evaluate((node) => getComputedStyle(node).animationName);
    expect(names).toBe("none");
  });
});
