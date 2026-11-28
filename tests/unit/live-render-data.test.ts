import { describe, expect, it } from "vitest";

import { GARMENTS_PER_PERSON, garments, pairsFor, type Person } from "@/ml/live-render/data/store";

// LiveRender's training data (ml/live-render): which garments each AI-generated person tries.

const person = (index: number, audience: Person["audience"]): Person => ({ id: `p${String(index).padStart(4, "0")}`, audience, framing: "full", prompt: "", model: "test" });

describe("LiveRender training pairs", () => {
  it("gives each person garments made for them, the same every run", () => {
    const people = [person(0, "women"), person(1, "men"), person(2, "women")];
    const pairs = pairsFor(people);
    const audience = new Map(garments().map((g) => [g.slug, g.audience]));
    for (const pair of pairs) expect(audience.get(pair.garment)).toBe(people.find((p) => p.id === pair.person)?.audience);
    expect(pairs.filter((p) => p.person === "p0000")).toHaveLength(GARMENTS_PER_PERSON);
    expect(new Set(pairs.map((p) => p.id)).size).toBe(pairs.length);
    expect(pairsFor(people)).toEqual(pairs);
  });

  it("spreads the garments evenly over people", () => {
    const people = Array.from({ length: 30 }, (_, i) => person(i, "women"));
    const counts = new Map<string, number>();
    for (const pair of pairsFor(people)) counts.set(pair.garment, (counts.get(pair.garment) ?? 0) + 1);
    const values = [...counts.values()];
    expect(values.length).toBe(garments().filter((g) => g.audience === "women").length);
    expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
  });
});
