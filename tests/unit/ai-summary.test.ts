import { describe, expect, it } from "vitest";

import { checkedWords, describeChanges, wordsMatchDesign } from "@/lib/ai/summary";
import type { DesignSpec } from "@/types/design-spec";

import { TEMPLATE, validSpec } from "../fixtures/design";

// The words under an AI option must describe that option: the planner's own title and summary are
// kept only if they name nothing (colour, pattern, decoration, fabric) the design lacks.

// The fixture: an Emerald bodice, an Emerald skirt with White polka dots, "Ava 2026" text and a decoration.
const spec = validSpec();

describe("checking the planner's words", () => {
  it("accepts words that only name what the design has", () => {
    expect(wordsMatchDesign("Emerald with white polka dots", spec, TEMPLATE)).toBe(true);
    expect(wordsMatchDesign("A fresh look for summer", spec, TEMPLATE)).toBe(true);
    expect(wordsMatchDesign("In cotton", spec, TEMPLATE)).toBe(true); // the garment's own fabric
  });

  it("catches a colour, pattern, decoration or fabric the design doesn't have", () => {
    expect(wordsMatchDesign("Navy shirt", spec, TEMPLATE)).toBe(false);
    expect(wordsMatchDesign("Emerald with stripes", spec, TEMPLATE)).toBe(false);
    expect(wordsMatchDesign("A white gingham check", spec, TEMPLATE)).toBe(false);
    expect(wordsMatchDesign("Emerald with butterflies", spec, TEMPLATE)).toBe(false);
    expect(wordsMatchDesign("Emerald silk", spec, TEMPLATE)).toBe(false);
    expect(wordsMatchDesign("Emerald silk", { ...spec, material: "silk" }, TEMPLATE)).toBe(true);
  });

  it("reads a two-word colour as one colour", () => {
    const blue: DesignSpec = { ...spec, parts: { bodice: { color: "#8fb8de" } }, layers: [] };
    expect(wordsMatchDesign("Sky Blue bodice", blue, TEMPLATE)).toBe(true);
    // "Pink" alone isn't one of this template's colour names, so it isn't judged.
    expect(wordsMatchDesign("Rose Pink bodice", blue, TEMPLATE)).toBe(false);
  });

  it("accepts a decoration's name when the option draws it as a motif", () => {
    const plain: DesignSpec = { ...spec, layers: [] };
    expect(wordsMatchDesign("A golden star on the chest", plain, TEMPLATE)).toBe(false);
    expect(wordsMatchDesign("A golden star on the chest", plain, TEMPLATE, "a small golden star")).toBe(true);
  });
});

describe("describing what an option changed", () => {
  const base = validSpec({ parts: {}, layers: [] });

  it("names the changed parts, fabric, style and new AI items", () => {
    const changed: DesignSpec = {
      ...base,
      parts: { skirt: { color: "#8fb8de", pattern: { id: "stripes", color: "#f5f5f0" } } },
      material: "linen",
      styleOptions: { ...base.styleOptions, dressLength: "maxi" },
      layers: [{ id: "ai-text", areaId: "front-chest", kind: "text", x: 0, y: 0, w: 1, h: 1, rotation: 0, text: { content: "AK", fontId: "inter", color: "#1b1b1b" } }],
    };
    const words = describeChanges(base, changed, TEMPLATE);
    expect(words.title).toBe("Sky Blue with White stripes");
    expect(words.summary).toMatch(/^Skirt in Sky Blue with White stripes; Linen fabric; Length: .+; “AK” in Black on the front chest\.$/);
    expect(wordsMatchDesign(`${words.title}. ${words.summary}`, changed, TEMPLATE)).toBe(true);
  });

  it("says so when nothing visible changed", () => {
    expect(describeChanges(base, base, TEMPLATE).summary).toBe("No visible change.");
  });

  it("keeps the planner's words when they're true and replaces only the wrong ones", () => {
    const blue: DesignSpec = { ...base, parts: { bodice: { color: "#8fb8de" } } };
    const kept = { title: "Sky Blue bodice", summary: "A calm sky blue bodice." };
    expect(checkedWords(kept, base, blue, TEMPLATE)).toEqual(kept);
    const promised = checkedWords({ title: "Argentina", summary: "Sky Blue with White stripes and a star." }, base, blue, TEMPLATE);
    expect(promised).toEqual({ title: "Argentina", summary: "Bodice in Sky Blue." });
  });
});
