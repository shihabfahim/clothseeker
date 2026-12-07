"use client";

import { Check } from "lucide-react";

import { MATERIALS, type Material, type MaterialId } from "@/lib/catalog/materials";
import { formatBDT } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { TemplateConfig } from "@/types/template";

// Fabric type: what the whole garment is made of (cotton, linen, silk…). The garment's own fabric is
// included in its price; the others show what they add. The chosen one's details show below.

/** A small CSS swatch hinting at the fabric's look: shine, slub, twill or crepe. */
function swatchStyle(material: Material): React.CSSProperties {
  const base = "#d8d2c6";
  const layers: string[] = [];
  if (material.sheen > 0) {
    const glow = Math.round(material.sheen * 60);
    layers.push(`linear-gradient(115deg, transparent 20%, rgba(255,255,255,0.${String(glow).padStart(2, "0")}) 45%, transparent 62%, rgba(0,0,0,0.14) 100%)`);
  }
  switch (material.texture) {
    case "slub":
      layers.push("repeating-linear-gradient(0deg, rgba(0,0,0,0.08) 0 1px, transparent 1px 3px)", "repeating-linear-gradient(90deg, rgba(255,255,255,0.18) 0 1px, transparent 1px 4px)");
      break;
    case "coarse":
      layers.push("repeating-linear-gradient(0deg, rgba(0,0,0,0.12) 0 2px, transparent 2px 5px)", "repeating-linear-gradient(90deg, rgba(0,0,0,0.08) 0 2px, transparent 2px 6px)");
      break;
    case "twill":
      layers.push("repeating-linear-gradient(45deg, rgba(0,0,0,0.12) 0 2px, transparent 2px 5px)");
      break;
    case "crepe":
      layers.push("radial-gradient(rgba(0,0,0,0.12) 0.6px, transparent 0.8px)");
      break;
    case "none":
      if (material.sheen <= 0) layers.push("repeating-linear-gradient(45deg, rgba(255,255,255,0.12) 0 1px, transparent 1px 3px)", "repeating-linear-gradient(-45deg, rgba(0,0,0,0.06) 0 1px, transparent 1px 3px)");
      break;
  }
  return { backgroundColor: base, backgroundImage: layers.join(", "), backgroundSize: material.texture === "crepe" ? "3px 3px" : undefined };
}

function Dots({ value, label }: { value: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${label}: ${value} of 3`}>
      {[1, 2, 3].map((n) => (
        <span key={n} className={cn("size-1.5 rounded-full", n <= value ? "bg-foreground/70" : "bg-foreground/15")} />
      ))}
    </span>
  );
}

export function MaterialPicker(props: { materials: TemplateConfig["materials"]; value: MaterialId; onChoose: (id: MaterialId) => void }) {
  const chosen = MATERIALS[props.value];
  const price = (id: MaterialId) => props.materials.options.find((o) => o.id === id)?.addOnPriceMinor ?? 0;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="material-heading">
      <div className="flex items-baseline justify-between gap-2">
        <h3 id="material-heading" className="text-sm font-medium">
          Fabric type
        </h3>
        <span className="text-xs text-muted-foreground">One fabric for the whole garment</span>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="group" aria-label="Fabric type" data-testid="material-grid">
        {props.materials.options.map(({ id }) => {
          const material = MATERIALS[id];
          const selected = id === props.value;
          const extra = price(id);
          return (
            <button
              key={id}
              type="button"
              aria-pressed={selected}
              aria-label={material.label}
              onClick={() => props.onChoose(id)}
              className={cn(
                "relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/40",
                selected ? "border-primary ring-1 ring-primary" : "hover:border-foreground/40",
              )}
            >
              <span className="block h-10 w-full" style={swatchStyle(material)} />
              <span className="flex flex-col border-t px-2 py-1.5">
                <span className="truncate text-xs font-medium">{material.label}</span>
                <span className="truncate text-[0.7rem] text-muted-foreground tabular-nums">{id === props.materials.default ? "Included" : extra > 0 ? `+${formatBDT(extra)}` : "No extra cost"}</span>
              </span>
              {selected && (
                <span className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-2.5" />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="flex flex-col gap-1.5 rounded-xl bg-secondary/60 px-3 py-2.5 text-xs" data-testid="material-details">
        <p>
          <span className="font-medium">{chosen.label}.</span> {chosen.blurb}
        </p>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          <span>{chosen.weight} weight</span>
          <span className="inline-flex items-center gap-1.5">
            Breathable <Dots value={chosen.breathable} label="Breathable" />
          </span>
          <span>{chosen.care}</span>
        </p>
      </div>
    </section>
  );
}
