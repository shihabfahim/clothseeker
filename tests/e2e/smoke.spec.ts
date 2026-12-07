import { expect, test } from "@playwright/test";

// Runs without seed data or Supabase Auth (CI uses a plain migrated Postgres).

test("home page renders the shop", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("ClothSeeker");
  await expect(page.getByRole("link", { name: "Shop women" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Shop men" })).toBeVisible();
});

test("product listing renders with filters", async ({ page }) => {
  await page.goto("/products?size=NOPE");
  await expect(page.getByRole("form", { name: "Filter the shop" })).toBeVisible();
  await expect(page.getByTestId("result-count")).toBeVisible();
});

test("unknown product shows a friendly not-found page", async ({ page }) => {
  await page.goto("/products/does-not-exist");
  await expect(page.getByText("This item isn't available.")).toBeVisible();
});

test("signed-out visitors are sent to sign in from the cart", async ({ page }) => {
  await page.goto("/cart");
  await expect(page).toHaveURL(/\/login\?next=%2Fcart$/);
});

test("admin area is hidden from signed-out visitors", async ({ page }) => {
  const response = await page.goto("/admin");
  expect(response?.status()).toBe(404);
});

test("signed-out visitors can only browse: designing pages send them to sign in", async ({ page }) => {
  for (const path of ["/customize/example", "/design/start", "/design/upload"]) {
    await page.goto(path);
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
  }
});

test("the menu has women's and men's sections", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("banner").getByRole("link", { name: "Men", exact: true }).click();
  await expect(page).toHaveURL(/\/products\?for=men$/);
  await expect(page.getByRole("heading", { name: "Men's shirts & panjabis" })).toBeVisible();
  await page.getByRole("group", { name: "Shop section" }).getByRole("link", { name: "Women" }).click();
  await expect(page.getByRole("heading", { name: "Women's dresses" })).toBeVisible();
});
