import { test, expect, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";

const SESSION_COOKIE = "clipflow_session";
const SESSION_TOKEN = "e2e-account-menu-token";
const DB_PATH = process.env.E2E_DATABASE_PATH || "/tmp/clipflow-e2e/clipflow.db";

// Keeps the check honest: the menu must sit inside the usable viewport.
const EDGE_TOLERANCE = 1;

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  // One user + one session in the throwaway test database, so the dashboard
  // renders without a Supabase sign-in.
  execFileSync(process.execPath, [path.join("tests", "e2e", "seed-account.mjs")], {
    env: { ...process.env, DATABASE_PATH: DB_PATH },
    stdio: "inherit",
  });
});

async function openDashboard(page: Page) {
  await page.context().addCookies([
    { name: SESSION_COOKIE, value: SESSION_TOKEN, domain: "127.0.0.1", path: "/", httpOnly: true },
  ]);
  await page.goto("/dashboard");
  await page.waitForLoadState("load");
  await expect(page.getByTestId("account-menu-button")).toBeVisible();
}

/** Returns null while the menu is inside the viewport, else a reason. */
async function menuOverflow(page: Page, selector: string): Promise<string | null> {
  const menu = page.locator(selector);
  const box = await menu.boundingBox();
  if (!box) return "menu has no box";
  const viewport = page.viewportSize();
  if (!viewport) return "no viewport";
  if (box.x < -EDGE_TOLERANCE) return `left overflow: x=${box.x}`;
  if (box.y < -EDGE_TOLERANCE) return `top overflow: y=${box.y}`;
  if (box.x + box.width > viewport.width + EDGE_TOLERANCE) {
    return `right overflow: right=${box.x + box.width} > ${viewport.width}`;
  }
  if (box.y + box.height > viewport.height + EDGE_TOLERANCE) {
    return `bottom overflow: bottom=${box.y + box.height} > ${viewport.height}`;
  }
  return null;
}

const MENU_SELECTOR = '[role="menu"][aria-label="Account menu"]';

/**
 * Clicks the trigger until the menu is in the DOM. The retry covers the gap
 * between the first paint and React hydration, when a click does nothing.
 */
async function openAccountMenu(page: Page, trigger: Locator) {
  const menu = page.locator(MENU_SELECTOR);
  await expect(async () => {
    // aria-expanded only flips after hydration, so it doubles as the "is the
    // click wired up yet" check.
    if ((await trigger.getAttribute("aria-expanded")) !== "true") {
      await trigger.click();
    }
    await expect(menu).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 25_000 });
  return menu;
}

async function expectInsideViewport(page: Page, selector: string) {
  await expect
    .poll(() => menuOverflow(page, selector), { timeout: 10_000 })
    .toBeNull();
}

for (const width of [375, 320]) {
  test(`header account menu stays inside a ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await openDashboard(page);

    const menu = await openAccountMenu(page, page.getByTestId("account-menu-button"));

    // The menu has many options, so it must also scroll inside its own box
    // instead of growing past the screen.
    const viewport = page.viewportSize()!;
    await expectInsideViewport(page, MENU_SELECTOR);

    const box = (await menu.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(viewport.width);

    // A menu that overflows must not create page-wide horizontal scrolling.
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(EDGE_TOLERANCE);

    // Escape still closes it.
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });
}

test("account menu plays its reverse motion before it unmounts", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await openDashboard(page);
  const menu = await openAccountMenu(page, page.getByTestId("account-menu-button"));

  const opening = await menu.evaluate((node) => getComputedStyle(node).animationName);
  expect(opening).toBe("menu-pop-in");

  await page.keyboard.press("Escape");
  await expect(menu).toHaveClass(/closing/);
  await expect
    .poll(() => menu.evaluate((node) => getComputedStyle(node).animationName), { timeout: 1_000 })
    .toBe("menu-pop-out");
  await expect(page.locator(MENU_SELECTOR)).toHaveCount(0, { timeout: 3_000 });
});

test("sidebar account menu stays inside a narrow desktop viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await openDashboard(page);

  // The sidebar copy of the trigger opens the menu to the right of the card.
  await openAccountMenu(page, page.getByRole("button", { name: "Open account menu" }).first());
  await expectInsideViewport(page, MENU_SELECTOR);
});
