import { expect, test, type Page } from "@playwright/test";

import { chooseFabric, openDesignTab, signUpFreshCustomer } from "./helpers";

// @supabase — needs the local Supabase stack with seed data (customizable seeded dresses).

const password = process.env.SEED_DEMO_PASSWORD ?? "clothseeker-demo";

async function signIn(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function openLinenDesigner(page: Page) {
  await page.goto("/products/linen-wrap-dress");
  await page.getByRole("link", { name: "Customize this dress" }).click();
  await expect(page).toHaveURL(/\/customize\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Design your Linen Wrap Dress" })).toBeVisible();
  await expect(page.getByTestId("design-canvas").locator("canvas").first()).toBeVisible();
}

test.describe("@supabase design screen", () => {
  test("customer designs, saves, sees it in My designs and adds it to the cart", async ({ page }) => {
    test.setTimeout(90_000);
    await signUpFreshCustomer(page);
    await openLinenDesigner(page);

    const total = page.getByTestId("design-total");
    const before = await total.textContent();
    await chooseFabric(page, "Skirt", "Emerald");
    await openDesignTab(page, "Personalise");
    await page.getByLabel("New text").fill("Noah's pick");
    await page.getByRole("button", { name: /Add text/ }).click();
    await openDesignTab(page, "Style");
    await page.getByRole("button", { name: /Square/ }).click();
    await expect(page.getByTestId("price-breakdown")).toContainText("Neckline: Square");
    await expect(page.getByTestId("price-breakdown")).toContainText("Text");
    expect(await total.textContent()).not.toBe(before);
    const expectedTotal = (await total.textContent())?.trim() ?? "";

    await page.getByRole("button", { name: "Save design" }).click();
    await expect(page.getByRole("status")).toContainText("Design saved");
    await expect(page).toHaveURL(/\?design=[0-9a-f-]{36}$/);

    await page.getByRole("link", { name: "My designs" }).click();
    await expect(page.getByTestId("design-list")).toContainText("Linen Wrap Dress");
    await expect(page.getByTestId("design-list")).toContainText(expectedTotal);

    // Reopen the saved design and add it to the cart.
    await page.getByTestId("design-list").getByRole("link", { name: /Linen Wrap Dress/ }).first().click();
    await expect(page.getByTestId("price-breakdown")).toContainText("Neckline: Square");
    await page.getByRole("button", { name: "Add to cart" }).click();
    await expect(page).toHaveURL(/\/cart$/);
    const line = page.getByTestId("custom-line").filter({ hasText: "Linen Wrap Dress" });
    await expect(line).toContainText(expectedTotal);
    await expect(page.getByRole("link", { name: "Checkout" })).toBeVisible();

    // Tidy up: deleting the design also removes it from the cart.
    await page.goto("/account/designs");
    page.once("dialog", (dialog) => void dialog.accept());
    const count = await page.getByRole("button", { name: "Delete Linen Wrap Dress design" }).count();
    await page.getByRole("button", { name: "Delete Linen Wrap Dress design" }).first().click();
    await expect(page.getByRole("button", { name: "Delete Linen Wrap Dress design" })).toHaveCount(count - 1);
    // Only check this test's design: other tests may use the same customer's cart in parallel.
    await page.goto("/cart");
    await expect(page.getByTestId("custom-line").filter({ hasText: "Linen Wrap Dress" })).toHaveCount(0);
  });

  test("a signed-out visitor signs in first, then lands on the design screen", async ({ page }) => {
    await page.goto("/products/linen-wrap-dress");
    await expect(page.getByRole("link", { name: "Customize this dress" })).toHaveCount(0);
    await page.getByRole("link", { name: "Sign in to customize or try it on" }).click();
    await signIn(page, "ava@example.test");
    await expect(page).toHaveURL(/\/products\/linen-wrap-dress$/);
    await page.getByRole("link", { name: "Customize this dress" }).click();
    await expect(page.getByRole("heading", { name: "Design your Linen Wrap Dress" })).toBeVisible();
  });


  test("a decoration gets a second colour, an outline and becomes a priced border that saves", async ({ page }) => {
    test.setTimeout(90_000);
    await signUpFreshCustomer(page);
    await openLinenDesigner(page);
    await openDesignTab(page, "Personalise");
    await page.getByRole("button", { name: "Decorations" }).click();
    await page.getByRole("button", { name: "Add Flower" }).click();
    const controls = page.getByTestId("decoration-controls");
    await expect(controls).toBeVisible();
    await controls.getByRole("group", { name: "Second color" }).getByRole("button").nth(2).click();
    await controls.getByRole("button", { name: "Outline" }).click();
    await controls.getByRole("button", { name: "Mirror" }).click();
    await controls.getByLabel("Repeat as a border").check();
    await expect(page.getByTestId("price-breakdown")).toContainText("Decoration × 6");
    await controls.getByLabel("How many").fill("9");
    await expect(page.getByTestId("price-breakdown")).toContainText("Decoration × 9");
    await page.getByRole("button", { name: "Save design" }).click();
    await expect(page.getByRole("status")).toContainText("Design saved");
    // Saved and re-checked by the server: reloading the saved design keeps the border.
    await expect(page).toHaveURL(/[?&]design=[0-9a-f-]{36}/);
    await page.reload();
    await expect(page.getByTestId("price-breakdown")).toContainText("Decoration × 9");
  });

  test("a decoration taken from another dress is cut out, recoloured and used as a priced border", async ({ page }) => {
    test.setTimeout(120_000);
    await signUpFreshCustomer(page);
    await openLinenDesigner(page);
    await openDesignTab(page, "Personalise");
    await page.getByRole("button", { name: "From another dress" }).click();
    await page.getByRole("button", { name: "Take a decoration from a dress" }).click();
    const dialog = page.getByTestId("cutout-dialog");
    await dialog.getByRole("button", { name: "Embroidered Eid Panjabi" }).click();
    // Draw a box around the embroidered placket.
    const picture = dialog.getByTestId("cutout-photo");
    await expect(picture.getByRole("img")).toBeVisible();
    const area = await picture.boundingBox();
    if (!area) throw new Error("no photo");
    await page.mouse.move(area.x + area.width * 0.43, area.y + area.height * 0.23);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * 0.57, area.y + area.height * 0.52, { steps: 8 });
    await page.mouse.up();
    await dialog.getByRole("button", { name: "Cut out", exact: true }).click();
    const result = dialog.getByTestId("cutout-result");
    await expect(result.getByRole("img", { name: "Decoration cut out of Embroidered Eid Panjabi" })).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText("29 cut-outs left today");
    // Swap its first colour for one of this dress's colours.
    await result.getByLabel("New colour for colour 1").selectOption({ index: 1 });
    await result.getByRole("button", { name: "Apply colours" }).click();
    await expect(dialog).toContainText("28 cut-outs left today");
    await result.getByRole("button", { name: "Use on my design" }).click();
    await expect(dialog).toHaveCount(0);

    const selected = page.getByTestId("selected-layer");
    await expect(selected).toContainText("Selected decoration (from a dress)");
    await expect(page.getByTestId("price-breakdown")).toContainText("Decoration");
    await selected.getByTestId("image-controls").getByRole("button", { name: "Mirror" }).click();
    await selected.getByLabel("Repeat as a border").check();
    await expect(page.getByTestId("price-breakdown")).toContainText("Decoration × 6");
    await page.getByRole("button", { name: "Save design" }).click();
    await expect(page.getByRole("status")).toContainText("Design saved");
    await expect(page).toHaveURL(/[?&]design=[0-9a-f-]{36}/);
    await page.reload();
    await expect(page.getByTestId("price-breakdown")).toContainText("Decoration × 6");
  });

  test("text can be embroidered and a decoration sequinned, each priced by its finish", async ({ page }) => {
    test.setTimeout(90_000);
    await signUpFreshCustomer(page);
    await openLinenDesigner(page);
    await openDesignTab(page, "Personalise");
    await page.getByLabel("New text").fill("Ava");
    await page.getByRole("button", { name: /^Add text/ }).click();
    const selected = page.getByTestId("selected-layer");
    const finish = selected.getByRole("group", { name: "Finish" });
    // Text can't be sequinned.
    await expect(finish.getByRole("button", { name: /^Sequins/ })).toHaveCount(0);
    await finish.getByRole("button", { name: /^Embroidery/ }).click();
    await expect(page.getByTestId("price-breakdown")).toContainText("Embroidery");

    await page.getByRole("button", { name: "Decorations" }).click();
    await page.getByRole("button", { name: "Add Star" }).click();
    await selected.getByRole("group", { name: "Finish" }).getByRole("button", { name: /^Sequins/ }).click();
    await expect(page.getByTestId("price-breakdown")).toContainText("Sequins");
    await page.getByRole("button", { name: "Save design" }).click();
    await expect(page.getByRole("status")).toContainText("Design saved");
    await expect(page).toHaveURL(/[?&]design=[0-9a-f-]{36}/);
    await page.reload();
    await expect(page.getByTestId("price-breakdown")).toContainText("Embroidery");
    await expect(page.getByTestId("price-breakdown")).toContainText("Sequins");
  });

  test("the dress can be made in another fabric, priced on top and kept when saved", async ({ page }) => {
    test.setTimeout(90_000);
    await signUpFreshCustomer(page);
    await openLinenDesigner(page);
    await openDesignTab(page, "Fabric");
    const fabrics = page.getByTestId("material-grid");
    // The linen wrap dress is made in linen: included in its price.
    await expect(fabrics.getByRole("button", { name: "Linen", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(fabrics.getByRole("button", { name: "Linen", exact: true })).toContainText("Included");
    const total = page.getByTestId("design-total");
    const before = await total.textContent();
    await fabrics.getByRole("button", { name: "Silk", exact: true }).click();
    await expect(page.getByTestId("material-details")).toContainText("Silk");
    await expect(page.getByTestId("price-breakdown")).toContainText("Fabric: Silk");
    await expect(total).not.toHaveText(before ?? "");
    await page.getByRole("button", { name: "Save design" }).click();
    await expect(page.getByRole("status")).toContainText("Design saved");
    await expect(page).toHaveURL(/[?&]design=[0-9a-f-]{36}/);
    await page.reload();
    await openDesignTab(page, "Fabric");
    await expect(page.getByTestId("material-grid").getByRole("button", { name: "Silk", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("price-breakdown")).toContainText("Fabric: Silk");
    // Back to its own fabric: no extra line.
    await page.getByTestId("material-grid").getByRole("button", { name: "Linen", exact: true }).click();
    await expect(page.getByTestId("price-breakdown")).not.toContainText("Fabric:");
  });

  test("dresses without a live template show a friendly page", async ({ page }) => {
    await signUpFreshCustomer(page);
    await page.goto("/customize/11111111-1111-4111-8111-111111111111");
    await expect(page.getByTestId("not-customizable")).toContainText("This item can't be customized");
  });
});
