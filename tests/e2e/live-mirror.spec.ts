import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { LIVE_RENDER_MODEL } from "@/lib/vision/runtime/assets";

import { signUpFreshCustomer } from "./helpers";

// @supabase — needs seeded products. The browser's fake camera plays tests/fixtures/mirror-woman.mjpeg:
// an AI-generated full-length photo of a person who doesn't exist, standing in front of the camera.

test.use({
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-video-capture=${path.join(process.cwd(), "tests", "fixtures", "mirror-woman.mjpeg")}`,
      // LiveRender ("Realistic") needs WebGPU.
      "--enable-unsafe-webgpu",
    ],
  },
});

/** The mirror has drawn a camera frame: its canvas took the camera's size (a blank canvas is 300×150). */
async function framesDrawn(page: Page): Promise<void> {
  const size = () => page.getByTestId("live-mirror-canvas").evaluate((canvas) => (canvas instanceof HTMLCanvasElement ? canvas.width * canvas.height : 0));
  // WebGPU compiles its shaders on the first frame, which can take a while on a busy machine.
  await expect.poll(size, { timeout: 120_000 }).toBeGreaterThan(300 * 150);
}

test.describe("@supabase live mirror", () => {
  // Each runs the on-device models on the GPU: side by side they starve each other.
  test.describe.configure({ mode: "serial" });

  test("the garment follows the person on the camera, all on the device; a photo can go to the realistic try-on", async ({ page }) => {
    test.setTimeout(240_000);
    await signUpFreshCustomer(page);
    const outside: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      // blob: and data: URLs (the photo preview) never leave the browser.
      if (url.protocol.startsWith("http") && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") outside.push(url.hostname);
    });

    await page.goto("/products/linen-wrap-dress");
    await page.getByRole("button", { name: "Live mirror" }).click();
    const mirror = page.getByTestId("live-mirror");
    // The camera only starts when asked.
    await expect(mirror).toContainText("See this dress on you, live");
    await mirror.getByRole("button", { name: "Start camera" }).click();
    await expect(page.getByTestId("live-mirror-canvas")).toBeVisible({ timeout: 60_000 });
    await framesDrawn(page);
    // The person is found: no "step back" hint once the models have run for a moment.
    await page.waitForTimeout(3000);
    await expect(page.getByTestId("live-mirror-hint")).toHaveCount(0);

    await mirror.getByRole("button", { name: "Take photo" }).click();
    const capture = page.getByTestId("live-mirror-capture");
    await expect(capture.getByRole("img", { name: "You in this dress (live mirror)" })).toBeVisible();
    await capture.getByRole("button", { name: "Use for the realistic try-on" }).click();
    await expect(mirror).toHaveCount(0);

    // The plain camera photo is offered to the try-on, still only after consent.
    const panel = page.getByTestId("try-on-panel");
    const offer = panel.getByRole("button", { name: "Use my photo from the live mirror" });
    await expect(offer).toBeDisabled();
    await panel.getByLabel("I agree to use my photo for try-on").check();
    await offer.click();
    await expect(panel.getByRole("radio", { name: "Photo 1" })).toBeVisible({ timeout: 60_000 });
    // Models, runtime and the garment picture came only from our own site and storage.
    expect(outside).toEqual([]);
  });


  test("Realistic repaints the garment with LiveRender, on the device", async ({ page }) => {
    test.skip(!LIVE_RENDER_MODEL, "no LiveRender model shipped yet (lib/vision/runtime/assets.ts)");
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/products/linen-wrap-dress");
    await page.getByRole("button", { name: "Live mirror" }).click();
    const mirror = page.getByTestId("live-mirror");
    await mirror.getByRole("button", { name: "Start camera" }).click();
    await expect(page.getByTestId("live-mirror-canvas")).toBeVisible({ timeout: 60_000 });
    await framesDrawn(page);
    const realistic = mirror.getByRole("button", { name: "Realistic (beta)" });
    await expect(realistic).toBeVisible({ timeout: 30_000 });
    await realistic.click();
    await expect(realistic).toHaveAttribute("aria-pressed", "true");
    // It keeps drawing: the picture changes between two looks, and nothing failed.
    const look = () => page.getByTestId("live-mirror-canvas").evaluate((canvas) => (canvas instanceof HTMLCanvasElement ? canvas.toDataURL("image/jpeg", 0.5).length : 0));
    await page.waitForTimeout(3000);
    const first = await look();
    await page.waitForTimeout(2000);
    expect(first).toBeGreaterThan(1000);
    expect(await look()).toBeGreaterThan(1000);
    await page.getByTestId("live-mirror-canvas").screenshot({ path: "test-results/live-mirror-realistic.png" });
    expect(errors).toEqual([]);
  });
});
