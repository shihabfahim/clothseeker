import type { Metadata } from "next";

import { requireUser } from "@/lib/auth/guards";

import { StartForms } from "./start-forms";

export const metadata: Metadata = { title: "Start a design — ClothSeeker" };

export default async function StartDesignPage() {
  // Signed-out visitors can only browse products; designing needs an account.
  const user = await requireUser("/design/start");
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold sm:text-4xl">Start a design</h1>
        <p className="max-w-2xl text-muted-foreground">Show us a dress you love or describe it. We&apos;ll find the closest ClothSeeker dress to start from, ready for you to customize.</p>
      </div>
      <StartForms signedIn={user.role === "CUSTOMER"} />
    </div>
  );
}
