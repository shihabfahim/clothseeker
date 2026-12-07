import type { GarmentType } from "@/lib/catalog/garment-types";

// What a custom garment is made of: cotton, linen, silk, wool and the rest. The garment's own fabric
// (the one its photo and ready-made price show) is the template's default and costs nothing extra;
// each other fabric the template offers adds its own price. One fabric for the whole garment.
// Each fabric also has a look (lib/design/material-look.ts) so the preview shows the change: silk
// shines, linen shows its slubby weave, wool its twill. Pure: no Node or browser imports.

export const MATERIAL_IDS = ["cotton", "linen", "khadi", "muslin", "silk", "satin", "georgette", "chiffon", "wool"] as const;
export type MaterialId = (typeof MATERIAL_IDS)[number];

/** How a fabric looks in the preview (lib/design/material-look.ts). */
export type MaterialTexture = "none" | "slub" | "coarse" | "twill" | "crepe";

export type Material = {
  id: MaterialId;
  label: string;
  /** One line for the customer: what it's like to wear. */
  blurb: string;
  weight: "Light" | "Medium" | "Heavy";
  /** How well it breathes in Dhaka's heat, 1 (warm) to 3 (very airy). */
  breathable: 1 | 2 | 3;
  care: string;
  /** Shine: 0 (matte) to 1 (glossy, like satin). Negative softens the photo's highlights (wool). */
  sheen: number;
  texture: MaterialTexture;
};

export const MATERIALS: Record<MaterialId, Material> = {
  cotton: { id: "cotton", label: "Cotton", blurb: "Soft, breathable everyday fabric.", weight: "Medium", breathable: 3, care: "Machine wash", sheen: 0, texture: "none" },
  linen: { id: "linen", label: "Linen", blurb: "Crisp and airy, with a natural slub. Creases easily.", weight: "Medium", breathable: 3, care: "Machine wash gentle", sheen: 0, texture: "slub" },
  khadi: { id: "khadi", label: "Khadi", blurb: "Handwoven cotton with a rustic, uneven texture.", weight: "Medium", breathable: 3, care: "Hand wash", sheen: 0, texture: "coarse" },
  muslin: { id: "muslin", label: "Muslin", blurb: "Fine, feather-light cotton weave.", weight: "Light", breathable: 3, care: "Hand wash", sheen: 0.15, texture: "crepe" },
  silk: { id: "silk", label: "Silk", blurb: "Smooth, with a soft glow. For special occasions.", weight: "Light", breathable: 2, care: "Dry clean", sheen: 0.75, texture: "none" },
  satin: { id: "satin", label: "Satin", blurb: "Glossy and fluid, catches the light.", weight: "Medium", breathable: 1, care: "Dry clean", sheen: 1, texture: "none" },
  georgette: { id: "georgette", label: "Georgette", blurb: "Light, flowing crepe that drapes well.", weight: "Light", breathable: 2, care: "Hand wash", sheen: 0.1, texture: "crepe" },
  chiffon: { id: "chiffon", label: "Chiffon", blurb: "Sheer and floaty; lined where needed.", weight: "Light", breathable: 2, care: "Hand wash", sheen: 0.2, texture: "crepe" },
  wool: { id: "wool", label: "Wool blend", blurb: "Warm, matte twill for winter.", weight: "Heavy", breathable: 1, care: "Dry clean", sheen: -0.3, texture: "twill" },
};

/** Default extra price (poisha) of each fabric over the garment's own. */
export const DEFAULT_MATERIAL_PRICES: Record<MaterialId, number> = {
  cotton: 0,
  linen: 60_000,
  khadi: 40_000,
  muslin: 90_000,
  silk: 180_000,
  satin: 80_000,
  georgette: 50_000,
  chiffon: 50_000,
  wool: 150_000,
};

/** Fabrics each kind of garment is usually made in. */
const OFFERED: Record<GarmentType, readonly MaterialId[]> = {
  dress: ["cotton", "linen", "muslin", "silk", "satin", "georgette", "chiffon"],
  shirt: ["cotton", "linen", "silk", "wool"],
  panjabi: ["cotton", "linen", "khadi", "muslin", "silk", "wool"],
};

export type MaterialOptions = { default: MaterialId; options: { id: MaterialId; addOnPriceMinor: number }[] };

/**
 * The fabrics a new template offers: the usual ones for its kind of garment at the default prices,
 * with the garment's own fabric (`own`) first and free.
 */
export function defaultMaterials(type: GarmentType, own: MaterialId = "cotton"): MaterialOptions {
  const ids = [own, ...OFFERED[type].filter((id) => id !== own)];
  return { default: own, options: ids.map((id) => ({ id, addOnPriceMinor: id === own ? 0 : DEFAULT_MATERIAL_PRICES[id] })) };
}
