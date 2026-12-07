import type { Metadata } from "next";

import { ForgotPasswordForm } from "../_auth/password-reset-forms";

export const metadata: Metadata = { title: "Forgot password — ClothSeeker" };

const LINK_ERROR = "That reset link has expired or was already used. Ask for a new one below.";

export default async function ForgotPasswordPage({ searchParams }: PageProps<"/forgot-password">) {
  const linkFailed = (await searchParams).error === "link";
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6 rounded-3xl border bg-card p-6 shadow-sm sm:my-6 sm:p-10">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-3xl font-semibold">Forgot your password?</h1>
        <p className="text-sm text-muted-foreground">
          Enter the email you signed up with and we&apos;ll send you a link to choose a new one.
        </p>
      </div>
      {linkFailed && (
        <p role="alert" className="text-sm text-destructive">
          {LINK_ERROR}
        </p>
      )}
      <ForgotPasswordForm />
    </div>
  );
}
