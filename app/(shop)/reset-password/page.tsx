import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth/session";

import { ResetPasswordForm } from "../_auth/password-reset-forms";

export const metadata: Metadata = { title: "Choose a new password — ClothSeeker" };

export default async function ResetPasswordPage() {
  // The emailed link (via /auth/confirm) signs the customer in before sending them here.
  const user = await getCurrentUser();
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6 rounded-3xl border bg-card p-6 shadow-sm sm:my-6 sm:p-10">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-3xl font-semibold">Choose a new password</h1>
        <p className="text-sm text-muted-foreground">
          {user ? "Pick a new password for your account." : "Open the reset link from your email to get here."}
        </p>
      </div>
      {user ? (
        <ResetPasswordForm />
      ) : (
        <Link href="/forgot-password" className={buttonVariants({ size: "lg" })}>
          Send me a reset link
        </Link>
      )}
    </div>
  );
}
