import { expect, test } from "./fixtures.js";
import { createSecuredProject } from "./project.js";

test("keeps note metadata and navigation current after body edits", async ({
  page,
}) => {
  await createSecuredProject(page);

  const editor = page.locator('.editor [contenteditable="true"]');
  await expect(editor).toBeVisible();
  await editor.fill("Editing the body should not rerender the whole workspace.");
  await expect(editor).toContainText("Editing the body");

  const title = page.getByLabel("Note title");
  await title.fill("Renamed from the editor");
  await expect(
    page.getByRole("navigation", { name: "Notes" })
      .getByRole("button", { name: "Renamed from the editor" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Add tag" }).click();
  const tagInput = page.getByRole("combobox", { name: "Add tag" });
  await tagInput.fill("research");
  await tagInput.press("Enter");
  await expect(page.locator(".note-tag-list").getByText("research", { exact: true })).toBeVisible();

  await page.getByRole("navigation", { name: "Notes" })
    .getByRole("button", { name: "Renamed from the editor" })
    .click();
  await expect(title).toHaveValue("Renamed from the editor");
  await expect(editor).toContainText("Editing the body");
});
