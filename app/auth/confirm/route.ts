import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { createSupabaseServerClient } from "@/lib/supabase/server";

// The link in a password-reset email lands here. It signs the customer in with the one-time
// token, then sends them to choose a new password. Only recovery links are accepted.
const linkSchema = z.union([
  // Our email template (supabase/templates/recovery.html): works in any browser.
  z.object({ token_hash: z.string().min(1).max(512), type: z.literal("recovery") }),
  // Supabase's default template (PKCE): works in the browser that asked for the link.
  z.object({ code: z.string().min(1).max(512) }),
]);

export async function GET(request: NextRequest) {
  const params = Object.fromEntries(request.nextUrl.searchParams);
  const parsed = linkSchema.safeParse(params);
  const failed = new URL("/forgot-password?error=link", request.nextUrl.origin);
  if (!parsed.success) {
    return NextResponse.redirect(failed);
  }

  const supabase = await createSupabaseServerClient();
  const { error } =
    "token_hash" in parsed.data
      ? await supabase.auth.verifyOtp({ type: "recovery", token_hash: parsed.data.token_hash })
      : await supabase.auth.exchangeCodeForSession(parsed.data.code);
  if (error) {
    console.warn(JSON.stringify({ level: "warn", msg: "auth.reset_link_rejected", error: error.code ?? error.name }));
    return NextResponse.redirect(failed);
  }
  return NextResponse.redirect(new URL("/reset-password", request.nextUrl.origin));
}
