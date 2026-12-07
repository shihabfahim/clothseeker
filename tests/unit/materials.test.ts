import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { defaultMaterials, MATERIAL_IDS, MATERIALS } from "@/lib/catalog/materials";
import { applyMaterialLook, hasMaterialLook } from "@/lib/design/material-look";
import { normalizeForRender } from "@/lib/design/normalize";
import { priceDesign } from "@/lib/design/pricing";
import { validateDesignAgainstTemplate } from "@/lib/design/validate";
import { renderPreview, storageAssets, type Assets } from "@/lib/renderer/render";
import { designSpecSchema } from "@/types/design-spec";

import { CONTEXT, TEMPLATE, validSpec } from "../fixtures/design";

// Fabrics: a garment is made in its own fabric (included in its price) or another one the template
// offers (priced on top), shown in the preview by the fabric's look.

const silk = TEMPLATE.materials.options.find((o) => o.id === "silk");

describe("choosing a fabric", () => {
  it("offers each kind of garment the usual fabrics, its own first and free", () => {
    expect(defaultMaterials("shirt", "linen")).toEqual({
      default: "linen",
      options: [
        { id: "linen", addOnPriceMinor: 0 },
        { id: "cotton", addOnPriceMinor: 0 },
        { id: "silk", addOnPriceMinor: 180_000 },
        { id: "wool", addOnPriceMinor: 150_000 },
      ],
    });
    for (const id of MATERIAL_IDS) expect(MATERIALS[id].id).toBe(id);
  });

  it("keeps designs without a fabric valid, and refuses one the garment doesn't offer", () => {
    expect(designSpecSchema.safeParse(validSpec()).success).toBe(true);
    expect(validateDesignAgainstTemplate(validSpec({ material: "silk" }), TEMPLATE, CONTEXT)).toEqual([]);
    expect(validateDesignAgainstTemplate(validSpec({ material: "wool" }), TEMPLATE, CONTEXT).map((i) => i.path)).toEqual(["material"]);
    expect(designSpecSchema.safeParse({ ...validSpec(), material: "tweed" }).success).toBe(false);
  });

  it("charges a fabric's extra price, and nothing for the garment's own", () => {
    expect(silk?.addOnPriceMinor).toBeGreaterThan(0);
    const base = priceDesign(validSpec(), TEMPLATE, 300_000);
    const inSilk = priceDesign(validSpec({ material: "silk" }), TEMPLATE, 300_000);
    expect(inSilk.lines).toContainEqual({ label: "Fabric: Silk", amountMinor: silk?.addOnPriceMinor });
    expect(inSilk.totalMinor - base.totalMinor).toBe(silk?.addOnPriceMinor);
    expect(priceDesign(validSpec({ material: TEMPLATE.materials.default }), TEMPLATE, 300_000)).toEqual(base);
  });
});

describe("the fabric's look", () => {
  let assets: Assets;
  beforeAll(async () => {
    const { storageWithTemplateAssets } = await import("../fixtures/design");
    assets = storageAssets(await storageWithTemplateAssets());
  });

  it("only changes the render plan for another fabric that looks different", () => {
    expect(normalizeForRender(validSpec(), TEMPLATE).material).toBeUndefined();
    expect(normalizeForRender(validSpec({ material: TEMPLATE.materials.default }), TEMPLATE).material).toBeUndefined();
    expect(normalizeForRender(validSpec({ material: "linen" }), TEMPLATE).material?.id).toBe("linen");
    expect(hasMaterialLook("cotton")).toBe(false);
  });

  it("is the same every time, stays on the fabric, and shines for satin", () => {
    // A 40×40 grey gradient (shading); the mask covers the left half.
    const width = 40;
    const height = 40;
    const make = () => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let p = 0; p < width * height; p += 1) {
        const v = 60 + Math.round(((p % width) / width) * 150);
        pixels.set([v, v, v, 255], p * 4);
      }
      return pixels;
    };
    const mask = new Uint8Array(width * height).map((_, p) => (p % width < 20 ? 255 : 0));
    const a = make();
    const b = make();
    applyMaterialLook(a, 4, mask, 1, width, height, "linen", 12);
    applyMaterialLook(b, 4, mask, 1, width, height, "linen", 12);
    expect(Array.from(a)).toEqual(Array.from(b));
    const plain = make();
    for (let p = 0; p < width * height; p += 1) {
      if (p % width >= 20) expect(a[p * 4]).toBe(plain[p * 4]); // off the fabric: untouched
    }
    const satin = make();
    applyMaterialLook(satin, 4, mask, 1, width, height, "satin", 12);
    // The brightest fabric brightens, the darkest deepens.
    expect(satin[19 * 4] ?? 0).toBeGreaterThan(plain[19 * 4] ?? 0);
    expect(satin[0] ?? 0).toBeLessThan(plain[0] ?? 0);
  });

  it("draws the fabric's look on the preview", async () => {
    const cotton = await sharp(await renderPreview(normalizeForRender(validSpec(), TEMPLATE), "front", assets)).raw().toBuffer();
    const linen = await sharp(await renderPreview(normalizeForRender(validSpec({ material: "linen" }), TEMPLATE), "front", assets)).raw().toBuffer();
    let changed = 0;
    for (let i = 0; i < cotton.length; i += 1) if (cotton[i] !== linen[i]) changed += 1;
    expect(changed).toBeGreaterThan(cotton.length * 0.01);
  });
});
