import { expect, test, type APIRequestContext } from "@playwright/test";

import { signUpFreshCustomer } from "./helpers";

// @supabase — needs the local Supabase stack. Supabase Auth sends the reset email to Mailpit.

const MAILPIT = "http://127.0.0.1:55424";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The reset link from the newest email to `email`, or "" while it hasn't arrived. */
async function resetLinkFor(request: APIRequestContext, email: string): Promise<string> {
  const search: unknown = await (await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
  const first = isRecord(search) && Array.isArray(search.messages) ? search.messages[0] : undefined;
  if (!isRecord(first) || typeof first.ID !== "string") return "";
  const message: unknown = await (await request.get(`${MAILPIT}/api/v1/message/${first.ID}`)).json();
  const html = isRecord(message) && typeof message.HTML === "string" ? message.HTML : "";
  return html.match(/href="([^"]*\/auth\/confirm[^"]*)"/)?.[1]?.replaceAll("&amp;", "&") ?? "";
}

test.describe("@supabase password reset", () => {
  test("a customer resets a forgotten password from the emailed link", async ({ page, context, request }) => {
    const email = await signUpFreshCustomer(page);
    await context.clearCookies();

    await page.goto("/login");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByRole("status")).toContainText("we've sent it a link");

    let link = "";
    await expect.poll(async () => (link = await resetLinkFor(request, email)), { timeout: 30_000 }).not.toBe("");

    // Opened in a fresh browser, like a link tapped on a phone.
    await context.clearCookies();
    await page.goto(link);
    await expect(page).toHaveURL(/\/reset-password$/);

    const newPassword = page.getByLabel("New password", { exact: true });
    await newPassword.fill("brand-new-pass-42");
    await expect(newPassword).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show password" }).first().click();
    await expect(newPassword).toHaveAttribute("type", "text");

    await page.getByLabel("Confirm new password").fill("brand-new-pass-42");
    await page.getByRole("button", { name: "Save new password" }).click();
    await page.waitForURL((u) => u.pathname === "/");

    // The old password no longer works; the new one does.
    await context.clearCookies();
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("e2e-password-123");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("brand-new-pass-42");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname === "/");
  });

  test("a used or broken link asks for a new one", async ({ page }) => {
    await page.goto("/auth/confirm?token_hash=not-a-real-token&type=recovery");
    await expect(page).toHaveURL(/\/forgot-password\?error=link$/);
    await expect(page.getByText("expired or was already used")).toBeVisible();
  });
});
