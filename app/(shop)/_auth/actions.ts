"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { safeNextPath } from "@/lib/auth/safe-next";
import { getCurrentUser } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db";
import { getClientEnv } from "@/lib/env/client";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type AuthFormState = { error?: string; notice?: string };

const email = z.email("Enter a valid email address").max(254).transform((v) => v.trim().toLowerCase());
const password = z.string().min(8, "Password must be at least 8 characters").max(72);

const signInSchema = z.object({ email, password: z.string().min(1).max(72), next: z.string().optional() });

const signUpSchema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(80),
  email,
  password,
  next: z.string().optional(),
});

function field(formData: FormData, key: string): string | undefined {
  const value = formData.get(key);
  return typeof value === "string" ? value : undefined;
}

export async function signIn(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = signInSchema.safeParse({
    email: field(formData, "email"),
    password: field(formData, "password"),
    next: field(formData, "next"),
  });
  if (!parsed.success) {
    return { error: "Enter your email and password." };
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error || !data.user) {
    // Same message for unknown email and wrong password, to avoid account enumeration.
    return { error: "Email or password is incorrect." };
  }

  const profile = await getPrisma().user.findUnique({ where: { id: data.user.id }, select: { role: true } });
  const fallback = profile?.role === "ADMIN" ? "/admin" : "/";
  redirect(safeNextPath(parsed.data.next, fallback));
}

export async function signUp(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = signUpSchema.safeParse({
    name: field(formData, "name"),
    email: field(formData, "email"),
    password: field(formData, "password"),
    next: field(formData, "next"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error || !data.user) {
    return { error: "We couldn't create that account. Try a different email, or sign in." };
  }

  // Sign-up always creates a customer. Admin accounts are only created by the seed/admin tooling.
  try {
    await getPrisma().user.upsert({
      where: { id: data.user.id },
      create: { id: data.user.id, email: parsed.data.email, name: parsed.data.name, role: "CUSTOMER" },
      update: {},
    });
  } catch {
    return { error: "We couldn't create that account. Try a different email, or sign in." };
  }

  if (!data.session) {
    return { notice: "Check your email to confirm your account, then sign in." };
  }
  redirect(safeNextPath(parsed.data.next));
}

export async function signOut(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/");
}

const resetRequestSchema = z.object({ email });

// Same reply whether or not the email has an account, so the form can't be used to find accounts.
const RESET_SENT =
  "If an account uses that email, we've sent it a link to choose a new password. The link works for 1 hour.";

export async function requestPasswordReset(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = resetRequestSchema.safeParse({ email: field(formData, "email") });
  if (!parsed.success) {
    return { error: "Enter a valid email address." };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: new URL("/auth/confirm", getClientEnv().NEXT_PUBLIC_APP_URL).toString(),
  });
  if (error) {
    if (error.status === 429) {
      return { error: "Too many requests. Wait a few minutes, then try again." };
    }
    console.error(JSON.stringify({ level: "error", msg: "auth.reset_request_failed", error: error.code ?? error.name }));
  }
  return { notice: RESET_SENT };
}

const newPasswordSchema = z
  .object({ password, confirm: z.string().max(72) })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match.", path: ["confirm"] });

export async function updatePassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = newPasswordSchema.safeParse({
    password: field(formData, "password"),
    confirm: field(formData, "confirm"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  }

  // The reset link signed the customer in; without that session there's nobody to update.
  const user = await getCurrentUser();
  if (!user) {
    return { error: "Your reset link has expired. Ask for a new one." };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    if (error.code === "same_password") {
      return { error: "Choose a password that's different from your old one." };
    }
    if (error.code === "weak_password") {
      return { error: "That password is too easy to guess. Try a longer one." };
    }
    console.error(JSON.stringify({ level: "error", msg: "auth.password_update_failed", error: error.code ?? error.name }));
    return { error: "We couldn't change your password. Try again." };
  }

  redirect(user.role === "ADMIN" ? "/admin" : "/");
}
