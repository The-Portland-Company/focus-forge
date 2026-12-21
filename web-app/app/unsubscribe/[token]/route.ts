import {
  handleUnsubscribeGet,
  handleUnsubscribePost,
} from "@/lib/notifications/unsubscribe-handlers";

/**
 * Email unsubscribe confirm page. GET renders a confirm button (no changes);
 * POST suppresses. Route handler (not a page) so it owns every response header.
 */
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  props: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await props.params;
  return handleUnsubscribeGet(token);
}

export async function POST(
  request: Request,
  props: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await props.params;
  return handleUnsubscribePost(request, token);
}
