import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { authorizeOrgAdmin } from "@/lib/media-storage/authorize";
import { toStatus } from "@/lib/media-storage/config";
import {
  completeRegistration,
  RegisterInputError,
  startRegistration,
} from "@/lib/media-storage/register";
import { AccountCenterError } from "@/lib/account-center/client";
import { getSessionAccessToken } from "@/lib/auth/tpc-session";

/**
 * Register-from-Forge for the org's Snap Shoot Share account.
 *   POST { step: "start",  email }               -> Account Center emails a code
 *   POST { step: "verify", email, code, name? }  -> token encrypted into
 *                                                   organizations.media_storage
 * Org admin/owner only. The token is never returned to the browser.
 */

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, props: Ctx) {
  try {
    const { id } = await props.params;
    const auth = await authorizeOrgAdmin(id);
    if (auth.errorResponse) return auth.errorResponse;

    const body = await request.json().catch(() => ({}));

    if (body.step === "start") {
      await startRegistration(body);
      return NextResponse.json({ ok: true, pending: true });
    }
    if (body.step !== "verify") {
      return NextResponse.json({ error: "Unknown step" }, { status: 400 });
    }

    const admin = getAdminClient();
    const { data: existing, error: readError } = await admin
      .from("organizations")
      .select("media_storage")
      .eq("id", id)
      .maybeSingle();
    if (readError) throw readError;
    if (!existing) {
      return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    }

    const doc = await completeRegistration(
      body,
      (existing as { media_storage?: unknown }).media_storage,
      {},
      { orgId: id, accessToken: await getSessionAccessToken() },
    );
    const { data, error } = await admin
      .from("organizations")
      .update({ media_storage: doc })
      .eq("id", id)
      .select("media_storage")
      .maybeSingle();
    if (error) throw error;

    return NextResponse.json({
      settings: toStatus((data as { media_storage?: unknown }).media_storage),
    });
  } catch (error) {
    if (error instanceof RegisterInputError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof AccountCenterError) {
      const status = error.status >= 400 && error.status < 500 ? error.status : 502;
      return NextResponse.json({ error: error.message }, { status });
    }
    console.error("Error registering media storage:", error);
    return NextResponse.json({ error: "Failed to register storage" }, { status: 500 });
  }
}
