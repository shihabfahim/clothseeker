import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";

import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/guards";
import { getPrisma } from "@/lib/db";
import { getDesignForEdit, loadDesignContext } from "@/lib/design/service";
import { getStorage } from "@/lib/storage/supabase";

import { EditorLoader } from "./editor-loader";

export const metadata: Metadata = { title: "Design your own — ClothSeeker" };

export default async function CustomizePage({ params, searchParams }: PageProps<"/customize/[productId]">) {
  const { productId } = await params;
  const { design, job, alts } = await searchParams;
  const db = getPrisma();
  const storage = getStorage();
  // Signed-out visitors can only browse products; designing needs an account.
  const user = await requireUser(`/customize/${productId}`);
  const customer = user.role === "CUSTOMER" ? user : null;
  // A customer's own dress (made from their photo) loads only for them.
  const context = await loadDesignContext(db, storage, productId, { viewerId: customer?.id ?? null });

  if (!context) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-2xl border bg-card p-8" data-testid="not-customizable">
        <h1 className="text-xl font-semibold">This item can&apos;t be customized</h1>
        <p className="text-muted-foreground">It may not offer custom designs, or it&apos;s temporarily unavailable.</p>
        <Link href="/products" className={buttonVariants({ variant: "outline" })}>
          Browse the shop
        </Link>
      </div>
    );
  }

  // Only the signed-in customer's own design is ever loaded; anything else starts a fresh design.
  const initialDesign =
    customer && typeof design === "string" ? await getDesignForEdit(db, storage, customer, design, context.template.productId) : null;
  // After "start from a description": the AI round already queued for this design, and other good matches.
  const initialAiJobId = initialDesign && typeof job === "string" && z.uuid().safeParse(job).success ? job : null;
  const altIds = typeof alts === "string" ? alts.split(",").filter((id) => z.uuid().safeParse(id).success).slice(0, 2) : [];
  const alternatives =
    initialDesign && altIds.length > 0
      ? await db.product.findMany({
          where: { id: { in: altIds }, status: "ACTIVE", template: { isActive: true } },
          select: { id: true, name: true },
        })
      : [];

  return (
    <EditorLoader
      productId={context.template.productId}
      productName={context.template.productName}
      templateId={context.template.templateId}
      templateVersion={context.template.version}
      aiEnabled={context.template.aiEnabled}
      ownDress={context.template.ownDress}
      config={context.template.config}
      imageUrls={context.template.imageUrls}
      availableSizes={context.availableSizes}
      basePrices={context.basePrices}
      customerId={customer?.id ?? null}
      initialDesign={initialDesign}
      initialAiJobId={initialAiJobId}
      alternatives={alternatives.map((a) => ({ productId: a.id, name: a.name }))}
    />
  );
}
