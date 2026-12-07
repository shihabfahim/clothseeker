import { DECORATIONS, type DecorationId } from "@/lib/catalog/decorations";
import { STYLE_GROUP_LABEL } from "@/lib/catalog/garment-types";
import { MATERIALS } from "@/lib/catalog/materials";
import { PATTERNS, type PatternId } from "@/lib/catalog/patterns";
import type { DesignSpec } from "@/types/design-spec";
import { styleOptionsFor, templateStyleGroups, type TemplateConfig } from "@/types/template";

import { AI_LAYER_PREFIX } from "./plan";

// The words shown under an AI option must be true. The planner writes its own title and summary, and
// smaller models sometimes promise things the option doesn't have ("stripes" on a plain shirt, a star
// that was never added). So the planner's words are checked against the finished design: if they
// name a colour, pattern, decoration or fabric the design doesn't contain, the customer gets a plain
// description of what the option actually changed instead. Pure: used by the worker, unit tested.

/** How the words for each pattern and decoration are spotted ("stripes", "striped", "polka dots"…). */
const PATTERN_WORDS: Record<PatternId, RegExp> = {
  stripes: /\bstrip(e|es|ed|y)\b/i,
  "polka-dots": /\b(polka|dots?|dotted|spots?|spotty)\b/i,
  gingham: /\bgingham\b/i,
  floral: /\bflorals?\b/i,
  plaid: /\b(plaid|tartan)\b/i,
  chevron: /\bchevrons?\b/i,
};
const DECORATION_WORDS: Record<DecorationId, RegExp> = {
  star: /\bstars?\b/i,
  heart: /\bhearts?\b/i,
  flower: /\bflowers?\b/i,
  bow: /\bbows?\b/i,
  sparkle: /\bsparkles?\b/i,
  butterfly: /\bbutterfl(y|ies)\b/i,
  leaf: /\b(leaf|leaves)\b/i,
  moon: /\b(moons?|crescents?)\b/i,
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (text: string) => new RegExp(`\\b${escape(text)}\\b`, "i");

/** What the finished design contains that words could name. */
function contents(spec: DesignSpec, template: TemplateConfig, motifPrompt: string | undefined) {
  const colors = new Set<string>();
  const patterns = new Set<string>();
  const decorations = new Set<string>();
  for (const part of Object.values(spec.parts)) {
    colors.add(part.color.toLowerCase());
    if (part.pattern) {
      patterns.add(part.pattern.id);
      colors.add(part.pattern.color.toLowerCase());
    }
    if (part.print?.kind === "decoration") {
      decorations.add(part.print.id);
      colors.add(part.print.color.toLowerCase());
    }
  }
  for (const layer of spec.layers) {
    if (layer.kind === "text") colors.add(layer.text.color.toLowerCase());
    if (layer.kind === "decoration") {
      decorations.add(layer.decoration.id);
      colors.add(layer.decoration.color.toLowerCase());
      if (layer.decoration.detail) colors.add(layer.decoration.detail.toLowerCase());
    }
  }
  return { colors, patterns, decorations, material: spec.material ?? template.materials.default, motif: motifPrompt ?? "" };
}

/** Whether `words` name nothing (of the template's colours, patterns, decorations, fabrics) that `spec` lacks. */
export function wordsMatchDesign(words: string, spec: DesignSpec, template: TemplateConfig, motifPrompt?: string): boolean {
  const has = contents(spec, template, motifPrompt);
  // A colour name the design doesn't use. Longer names first, so "Sky Blue" is judged as one colour.
  let rest = words;
  for (const color of [...template.allowedColors].sort((a, b) => b.name.length - a.name.length)) {
    const re = wordRe(color.name);
    if (!re.test(rest)) continue;
    if (!has.colors.has(color.hex.toLowerCase())) return false;
    rest = rest.replace(new RegExp(re.source, "gi"), " ");
  }
  for (const pattern of PATTERNS) {
    if (PATTERN_WORDS[pattern.id].test(words) && !has.patterns.has(pattern.id)) return false;
  }
  for (const decoration of DECORATIONS) {
    if (!DECORATION_WORDS[decoration.id].test(words)) continue;
    const shown =
      has.decorations.has(decoration.id) ||
      DECORATION_WORDS[decoration.id].test(has.motif) ||
      (decoration.id === "flower" && has.patterns.has("floral"));
    if (!shown) return false;
  }
  for (const material of Object.values(MATERIALS)) {
    const word = material.label.split(" ")[0] ?? material.label;
    if (wordRe(word).test(words) && material.id !== has.material) return false;
  }
  return true;
}

const lower = (text: string) => text.toLowerCase();

/** A plain description of what `spec` changed from `base`, for when the planner's words can't be trusted. */
export function describeChanges(base: DesignSpec, spec: DesignSpec, template: TemplateConfig): { title: string; summary: string } {
  const colorName = (hex: string) => template.allowedColors.find((c) => c.hex.toLowerCase() === hex.toLowerCase())?.name ?? hex;
  const patternLabel = (id: string) => lower(PATTERNS.find((p) => p.id === id)?.label ?? id);
  const decorationLabel = (id: string) => lower(DECORATIONS.find((d) => d.id === id)?.label ?? id);
  const areaLabel = (id: string) => lower(template.placementAreas.find((a) => a.id === id)?.label ?? "garment");

  const changes: string[] = [];
  let title = "";
  for (const region of template.regions) {
    const part = spec.parts[region.id];
    if (!part || JSON.stringify(part) === JSON.stringify(base.parts[region.id])) continue;
    const look = part.pattern ? `${colorName(part.color)} with ${colorName(part.pattern.color)} ${patternLabel(part.pattern.id)}` : colorName(part.color);
    changes.push(template.regions.length > 1 ? `${region.label} in ${look}` : look);
    title ||= look;
  }
  if (spec.material !== base.material) {
    const label = MATERIALS[spec.material ?? template.materials.default].label;
    changes.push(`${label} fabric`);
    title ||= label;
  }
  for (const group of templateStyleGroups(template)) {
    const chosen = spec.styleOptions[group];
    if (chosen === base.styleOptions[group]) continue;
    const label = styleOptionsFor(template, group).find((o) => o.id === chosen)?.label ?? chosen;
    changes.push(`${STYLE_GROUP_LABEL[group]}: ${label}`);
    title ||= label ?? "";
  }
  const before = new Set(base.layers.map((l) => JSON.stringify(l)));
  for (const layer of spec.layers) {
    if (!layer.id.startsWith(AI_LAYER_PREFIX) || before.has(JSON.stringify(layer))) continue;
    const what =
      layer.kind === "text"
        ? `“${layer.text.content}” in ${colorName(layer.text.color)}`
        : layer.kind === "decoration"
          ? `a ${colorName(layer.decoration.color)} ${decorationLabel(layer.decoration.id)}`
          : "a drawn motif";
    changes.push(`${what} on the ${areaLabel(layer.areaId)}`);
    title ||= what;
  }
  const kept = new Set(spec.layers.map((l) => l.id));
  if (base.layers.some((l) => l.id.startsWith(AI_LAYER_PREFIX) && !kept.has(l.id))) changes.push("earlier AI items removed");

  const sentence = changes.length > 0 ? changes.join("; ") : "no visible change";
  return {
    title: (title || "This design").slice(0, 40),
    summary: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`.slice(0, 200),
  };
}

/** The title and summary to show for an option: the planner's own, unless they describe something the design lacks. */
export function checkedWords(
  planned: { title: string; summary: string },
  base: DesignSpec,
  spec: DesignSpec,
  template: TemplateConfig,
  motifPrompt?: string,
): { title: string; summary: string } {
  const titleOk = wordsMatchDesign(planned.title, spec, template, motifPrompt);
  const summaryOk = planned.summary.length > 0 && wordsMatchDesign(planned.summary, spec, template, motifPrompt);
  if (titleOk && summaryOk) return planned;
  const plain = describeChanges(base, spec, template);
  return { title: titleOk ? planned.title : plain.title, summary: summaryOk ? planned.summary : plain.summary };
}
