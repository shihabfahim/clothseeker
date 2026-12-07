import { describe, expect, it } from "vitest";

import { coverageBounds, liveRenderInput, liveRenderOutput, previousPlacement, RENDER_H, RENDER_W, renderBox } from "@/lib/vision/mirror/live-render";

// LiveRender in the live mirror: the crop it reads (as its training data was cut), its input and output,
// and lining up its previous answer with a moved crop.

describe("LiveRender in the live mirror", () => {
  it("crops around the garment as the training data was: arms' room, then the model's 3:4 shape", () => {
    // A garment 100 wide and 300 tall: grown to 140 × 350, then widened to 3:4 (262.5 × 350).
    const box = renderBox({ left: 100, top: 50, right: 200, bottom: 350 });
    expect(box.height).toBeCloseTo(350);
    expect(box.width).toBeCloseTo((350 * RENDER_W) / RENDER_H);
    expect(box.x + box.width / 2).toBeCloseTo(150);
    expect(box.y + box.height / 2).toBeCloseTo(200);
    // A wide one grows in height instead.
    const wide = renderBox({ left: 0, top: 0, right: 300, bottom: 100 });
    expect(wide.width).toBeCloseTo(420);
    expect(wide.height).toBeCloseTo((420 * RENDER_H) / RENDER_W);
  });

  it("finds where the garment covers from its alpha, in frame pixels", () => {
    const width = 10;
    const rgba = new Uint8ClampedArray(width * 8 * 4);
    for (const [x, y] of [
      [2, 3],
      [6, 5],
    ]) {
      rgba[((y ?? 0) * width + (x ?? 0)) * 4 + 3] = 255;
    }
    rgba[(1 * width + 9) * 4 + 3] = 100; // faint: not counted
    expect(coverageBounds(rgba, width, 8, 4)).toEqual({ left: 8, top: 12, right: 28, bottom: 24 });
    expect(coverageBounds(new Uint8ClampedArray(16), 2, 2, 1)).toBeNull();
  });

  it("stacks frame, coverage and previous answer as planes, and reads the answer back as RGBA", () => {
    const plane = RENDER_W * RENDER_H;
    const frame = new Uint8ClampedArray(plane * 4).fill(255);
    const cover = new Uint8ClampedArray(plane * 4);
    cover[3] = 255;
    const previous = new Uint8ClampedArray(plane * 4);
    previous[1] = 51;
    const input = liveRenderInput(frame, cover, previous);
    expect(input.length).toBe(plane * 7);
    expect(input[0]).toBe(1);
    expect(input[3 * plane]).toBe(1);
    expect(input[3 * plane + 1]).toBe(0);
    expect(input[5 * plane]).toBeCloseTo(0.2);

    const output = new Float32Array(plane * 4);
    output[0] = 1;
    output[3 * plane] = 0.5;
    const rgba = liveRenderOutput(output);
    expect([...rgba.slice(0, 4)]).toEqual([255, 0, 0, 128]);
  });

  it("lines the previous answer up with a crop that moved a little, and lets it go after a big move", () => {
    const box = { x: 100, y: 100, width: 192, height: 256 };
    expect(previousPlacement(box, box)).toEqual({ x: 0, y: 0, width: RENDER_W, height: RENDER_H });
    const moved = previousPlacement(box, { ...box, x: 110 });
    expect(moved?.x).toBeCloseTo(-10);
    expect(previousPlacement(box, { ...box, x: 200 })).toBeNull();
    expect(previousPlacement(box, { x: 100, y: 100, width: 300, height: 400 })).toBeNull();
  });
});
