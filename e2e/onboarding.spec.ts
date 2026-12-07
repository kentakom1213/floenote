import { createPortableProjectExport } from "@floe-note/document";

import { expect, test } from "./fixtures.js";
import { createSecuredProject } from "./project.js";

test("introduces the local-first concept and prioritizes a new passkey on first run", async ({
  page,
}) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", {
      name: "Local-first notes, across your devices",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start writing" }).click();

  const createPasskey = page.getByRole("button", {
    name: "Create new passkey",
  });
  const syncedPasskey = page.getByRole("button", {
    name: "Use a synced passkey",
  });

  await expect(createPasskey).toHaveClass("unlock-primary-action");
  await expect(syncedPasskey).toHaveClass("unlock-secondary-action");
  await expect(page.getByText("Shown on your other devices.")).toBeVisible();
});

test("starts writing in a default Workspace without naming it", async ({ page }) => {
  await createSecuredProject(page);
  await expect(page.locator(".brand-row")).toContainText("Personal");
});

test("keeps portable and Markdown imports reachable on first run", async ({
  page,
}) => {
  await page.goto("/");
  const importEntry = page.getByRole("button", { name: /Import existing data/ });
  await expect(importEntry).toBeVisible();
  await expect(page.getByRole("button", { name: /Floe Project/ })).toHaveCount(0);
  await importEntry.click();
  await expect(page.getByRole("heading", { name: "Import existing data" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start writing" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Floe Workspace/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Markdown directory/ })).toBeVisible();
  await page.getByRole("button", { name: /Back/ }).click();
  await expect(importEntry).toBeVisible();
  await importEntry.click();

  await page.getByRole("button", { name: /Floe Project/ }).click();
  await expect(page.getByRole("heading", { name: "Secure this device" })).toBeVisible();
  await page.getByRole("button", { name: /Back/ }).click();
  await expect(page.getByRole("heading", { name: "Import existing data" })).toBeVisible();
  await page.getByRole("button", { name: /Floe Project/ }).click();
  await page.getByLabel("Device name").fill("Import test device");
  await page.getByRole("button", { name: "Create new passkey" }).click();
  await expect(page.getByRole("dialog", { name: "Import Floe export" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Import existing data" })).toBeVisible();

  await page.getByRole("button", { name: /Floe Workspace/ }).click();
  await expect(page.getByRole("dialog", { name: "Import Workspace" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: /Markdown directory/ }).click();
  await expect(page.getByRole("dialog", { name: "Import Markdown directory" })).toBeVisible();
});

test("starts with only the imported Project when onboarding from a Floe archive", async ({ page }) => {
  const archive = createPortableProjectExport(
    {
      name: "Research",
      documents: [{
        title: "From archive",
        body: "# Imported\n",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        tags: ["research"],
      }],
    },
    { exportedAt: 1_700_000_000_000 },
  ).archive;

  await page.goto("/");
  await page.getByRole("button", { name: /Import existing data/ }).click();
  await page.getByRole("button", { name: /Floe Project/ }).click();
  await page.getByLabel("Device name").fill("Import test device");
  await page.getByRole("button", { name: "Create new passkey" }).click();
  const commitPromise = page.waitForResponse((response) =>
    /\/workspaces\/[^/]+\/security\/transitions$/.test(response.url()) && response.request().method() === "POST",
  );
  await page.getByRole("dialog", { name: "Import Floe export" }).locator('input[type="file"]').setInputFiles({
    name: "Research.floe.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(archive),
  });

  expect((await commitPromise).status()).toBe(201);
  await expect(page.locator(".brand-row")).toContainText("Personal");
  await expect(page.getByLabel("Switch Project, current Research")).toBeVisible();
  await expect(page.getByLabel("Note title")).toHaveValue("From archive");
  await expect(page).toHaveURL(/\/w\/[^/]+\/n\/[^/]+$/);
  await page.getByLabel(/Switch Project, current/).click();
  await expect(page.getByRole("button", { name: "Notes", exact: true })).toHaveCount(0);
});
