"use client";

import { useState } from "react";

import { GROUP_ICON, styleIcon } from "@/lib/catalog/style-icons";
import { formatBDT } from "@/lib/money";
import type { DesignSpec } from "@/types/design-spec";
import { STYLE_GROUP_LABEL, type StyleGroup } from "@/lib/catalog/garment-types";
import { styleOptionsFor, templateStyleGroups, type TemplateConfig } from "@/types/template";

import { AccordionRow, LineIcon, StylePicture, Tile } from "./editor-ui";

// Style tab: one row per style group of the garment type (e.g. neckline, sleeves, length) that opens
// into picture tiles. A tile shows the admin's reference picture, else a real photo of the garment in
// that style when the template has one (zoomed on the part that changes), else a line drawing.

/**
 * Where to look in a garment photo for each group: the window's width (fraction of the photo's width,
 * null for the whole photo) and top (fraction of its height). Photos are lined up with the shoulders 6%
 * from the top (lib/garment-photo/align.ts), so the neck is in the top fifth.
 */
const PHOTO_WINDOW: Record<StyleGroup, { width: number; top: number } | null> = {
  neckline: { width: 0.34, top: 0 },
  collar: { width: 0.3, top: 0 },
  sleeveLength: { width: 0.8, top: 0 },
  fit: { width: 0.75, top: 0.04 },
  dressLength: null,
  length: null,
};

/** Garment photos are 900×1170; tiles are square. */
const PHOTO_ASPECT = 900 / 1170;

function photoStyle(url: string, group: StyleGroup): React.CSSProperties {
  const window = PHOTO_WINDOW[group];
  if (!window) return { backgroundImage: `url("${url}")`, backgroundSize: "contain", backgroundPosition: "50% 50%" };
  const height = window.width * PHOTO_ASPECT;
  return { backgroundImage: `url("${url}")`, backgroundSize: `${100 / window.width}%`, backgroundPosition: `50% ${(window.top / (1 - height)) * 100}%` };
}

/**
 * The front photo showing `optionId` for `group`: of the pictures with that option, the one sharing the
 * most of the design's other choices. Null when no picture shows it.
 */
function optionPhoto(config: TemplateConfig, choices: DesignSpec["styleOptions"], group: StyleGroup, optionId: string): string | null {
  let best: { image: string; shared: number } | null = null;
  for (const variant of config.styleVariants) {
    if (variant.side !== "front" || variant.match[group] !== optionId) continue;
    const shared = Object.entries(variant.match).filter(([g, id]) => g !== group && choices[g as StyleGroup] === id).length;
    if (!best || shared > best.shared) best = { image: variant.image, shared };
  }
  return best?.image ?? null;
}

export function StyleTab(props: {
  config: TemplateConfig;
  spec: DesignSpec;
  imageUrls: Readonly<Record<string, string>>;
  /** The template has style pictures, so the preview follows these choices. */
  previewFollows: boolean;
  onChoose: (group: StyleGroup, optionId: string) => void;
}) {
  const { config, spec } = props;
  const groups = templateStyleGroups(config);
  const [open, setOpen] = useState<StyleGroup | null>(groups[0] ?? null);

  return (
    <div className="flex flex-col">
      {groups.map((group) => {
        const options = styleOptionsFor(config, group);
        const chosen = options.find((o) => o.id === spec.styleOptions[group]);
        return (
          <AccordionRow
            key={group}
            id={`style-${group}`}
            title={STYLE_GROUP_LABEL[group]}
            value={chosen?.label}
            icon={<LineIcon icon={GROUP_ICON[group]} className="size-8" />}
            open={open === group}
            onToggle={() => setOpen((g) => (g === group ? null : group))}
          >
            <div className="grid grid-cols-3 gap-2.5" role="group" aria-label={STYLE_GROUP_LABEL[group]}>
              {options.map((option) => {
                const price = option.addOnPriceMinor > 0 ? `+${formatBDT(option.addOnPriceMinor)}` : undefined;
                const imageUrl = option.referenceImageKey ? props.imageUrls[option.referenceImageKey] : undefined;
                const photoKey = imageUrl ? null : optionPhoto(config, spec.styleOptions, group, option.id);
                const photoUrl = photoKey ? props.imageUrls[photoKey] : undefined;
                return (
                  <Tile
                    key={option.id}
                    label={option.label}
                    price={price}
                    ariaLabel={price ? `${option.label} ${price}` : option.label}
                    selected={spec.styleOptions[group] === option.id}
                    onClick={() => props.onChoose(group, option.id)}
                  >
                    {photoUrl ? (
                      <span
                        className="absolute inset-0 bg-white bg-no-repeat"
                        style={photoStyle(photoUrl, group)}
                      />
                    ) : (
                      <StylePicture icon={styleIcon(group, option.id)} imageUrl={imageUrl} />
                    )}
                  </Tile>
                );
              })}
            </div>
          </AccordionRow>
        );
      })}
      {props.previewFollows && <p className="pt-4 text-xs text-muted-foreground">The preview changes shape as you choose.</p>}
    </div>
  );
}
