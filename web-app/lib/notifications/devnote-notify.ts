import { getAppBaseUrl } from "@/lib/auth/urls";
import { sendEmailMessage } from "@/lib/email";
import { decodeDevnotesMeta, stripDevnotesMeta } from "@/lib/devnotes-meta";
import { parseProofVideos } from "@/lib/client-report/proof";
import { richTextToPlainText } from "@/lib/rich-text";
import {
  getProjectNotificationRecipients,
  type RecipientProfile,
  type RecipientSource,
} from "./recipients";
import {
  filterSuppressedRecipients,
  type PreferenceStore,
} from "./preferences";
import { buildDevnoteScopes, type NotificationScope } from "./scopes";
import { sealUnsubscribeToken } from "./unsubscribe-token";

/**
 * Documented DevNotes meta fields read here (decoded `[DEVNOTES_META:...]`;
 * Workstream F owns writing them):
 *   creator_email / creator_name : who reported (already stamped by DevNotes)
 *   unauthenticated (boolean)    : true => "User Reported — Unauthenticated"
 *   report_url (string, optional): link to the client report page; only used
 *                                  when it is https and on this app's origin.
 * Report links are stored hashed, so a report URL cannot be rebuilt here; until
 * F supplies report_url the email links to the project in Focus: Forge.
 */
export const UNAUTHENTICATED_PHRASE = "User Reported — Unauthenticated";

export interface DevnoteTask {
  id: string;
  name: string;
  description: string | null;
  devnotes_meta?: string | null;
  project_id: string | null;
  section_id?: string | null;
  parent_id?: string | null;
}

export function isDevnoteTask(task: Pick<DevnoteTask, "devnotes_meta" | "description">) {
  return !!decodeDevnotesMeta(task.devnotes_meta) || !!decodeDevnotesMeta(task.description);
}

export function unsubscribeUrl(token: string) {
  return `${getAppBaseUrl()}/unsubscribe/${token}`;
}

function esc(v: string) {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface DevnoteEmailInput {
  task: DevnoteTask;
  projectName?: string | null;
  reporterName: string;
  unauthenticated: boolean;
  reportUrl: string;
  videos: { watchUrl: string; caption: string | null; steps: string[] }[];
  descriptionText: string;
  recipientName: string;
  /** Pre-sealed unsubscribe links, one per scope. */
  unsubscribeLinks: { label: string; url: string }[];
}

export function renderDevnoteEmail(i: DevnoteEmailInput) {
  const subject = `${i.unauthenticated ? "[Unauthenticated] " : ""}New DevNotes report: ${i.task.name}`;
  const lines: string[] = [`Hi ${i.recipientName},`, ""];
  lines.push(`Reported by: ${i.reporterName}`);
  if (i.unauthenticated) lines.push(UNAUTHENTICATED_PHRASE);
  if (i.projectName) lines.push(`Project: ${i.projectName}`);
  lines.push("", `Task: ${i.task.name}`);
  if (i.descriptionText) lines.push("", i.descriptionText);
  lines.push("", `Client report page: ${i.reportUrl}`);
  for (const v of i.videos) {
    lines.push("", `Video: ${v.watchUrl}${v.caption ? ` (${v.caption})` : ""}`);
    if (v.steps.length) {
      lines.push("Steps:", ...v.steps.map((s, n) => `  ${n + 1}. ${s}`));
    }
  }
  lines.push("", "Unsubscribe:", ...i.unsubscribeLinks.map((l) => `- ${l.label}: ${l.url}`));
  const text = lines.join("\n");

  const btn = (url: string, label: string, primary = false) =>
    `<a href="${esc(url)}" style="display:inline-block;margin:0 8px 8px 0;padding:9px 14px;border-radius:8px;font-size:13px;text-decoration:none;${
      primary ? "background:#ffffff;color:#0a0a0a;" : "background:#3f3f46;color:#e4e4e7;"
    }">${esc(label)}</a>`;
  const videosHtml = i.videos
    .map(
      (v) =>
        `<p style="margin:16px 0 4px;color:#d4d4d8;font-size:14px;">Video: <a href="${esc(v.watchUrl)}" style="color:#93c5fd;">${esc(v.caption || "Watch the recording")}</a></p>` +
        (v.steps.length
          ? `<ol style="margin:4px 0 0;padding-left:20px;color:#d4d4d8;font-size:14px;line-height:22px;">${v.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>`
          : ""),
    )
    .join("");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px;background:#0a0a0a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
<div style="max-width:560px;margin:0 auto;background:#27272a;border:1px solid #3f3f46;border-radius:14px;padding:28px;color:#d4d4d8;">
<div style="font-size:22px;font-weight:700;color:#fff;">Focus: Forge</div>
<p style="font-size:15px;margin:20px 0 8px;">Hi ${esc(i.recipientName)},</p>
<p style="font-size:15px;margin:0;">Reported by <strong>${esc(i.reporterName)}</strong>${i.projectName ? ` in ${esc(i.projectName)}` : ""}.</p>
${i.unauthenticated ? `<p style="margin:12px 0 0;display:inline-block;padding:4px 10px;border-radius:6px;background:#7c2d12;color:#fed7aa;font-size:13px;font-weight:600;">${esc(UNAUTHENTICATED_PHRASE)}</p>` : ""}
<h2 style="font-size:18px;color:#fff;margin:20px 0 8px;">${esc(i.task.name)}</h2>
${i.descriptionText ? `<p style="font-size:14px;line-height:22px;white-space:pre-wrap;margin:0;">${esc(i.descriptionText)}</p>` : ""}
<p style="margin:20px 0 0;">${btn(i.reportUrl, "Open client report page", true)}</p>
${videosHtml}
<div style="margin-top:28px;padding-top:16px;border-top:1px solid #3f3f46;">
<p style="font-size:12px;color:#a1a1aa;margin:0 0 10px;">Stop these emails (you will be asked to confirm):</p>
${i.unsubscribeLinks.map((l) => btn(l.url, l.label)).join("")}
</div></div></body></html>`;
  return { subject, html, text };
}

function reportUrlFrom(meta: Record<string, unknown> | null, fallback: string) {
  const raw = meta?.report_url;
  if (typeof raw !== "string") return fallback;
  try {
    const u = new URL(raw);
    const base = new URL(getAppBaseUrl());
    if (u.origin === base.origin && u.pathname.startsWith("/report/")) return u.toString();
  } catch {
    /* fall through */
  }
  return fallback;
}

export interface NotifyAllDeps {
  recipients?: RecipientSource;
  preferences?: PreferenceStore;
  send?: typeof sendEmailMessage;
}

/**
 * Email every distinct active member of the task's project (direct members and
 * org members) except suppressed (recipient, scope) pairs. Returns counts.
 * Throws on a preference lookup failure so nobody is mailed blind.
 */
export async function notifyAllDevnoteCreated(
  options: {
    task: DevnoteTask;
    projectName?: string | null;
    organizationId?: string | null;
    organizationName?: string | null;
    taskLink: string;
    fallbackReporterName: string;
  },
  deps: NotifyAllDeps = {},
) {
  const { task } = options;
  if (!task.project_id) return { sent: 0, skipped: 0 };
  const meta = decodeDevnotesMeta(task.devnotes_meta) || decodeDevnotesMeta(task.description);
  const reporterName =
    (typeof meta?.creator_name === "string" && meta.creator_name.trim()) ||
    (typeof meta?.creator_email === "string" && meta.creator_email.trim()) ||
    options.fallbackReporterName;
  const unauthenticated = meta?.unauthenticated === true;

  const scopes = buildDevnoteScopes({
    taskId: task.id,
    parentId: task.parent_id,
    sectionId: task.section_id,
    projectId: task.project_id,
    organizationId: options.organizationId,
    projectName: options.projectName,
    organizationName: options.organizationName,
  });

  const all = await getProjectNotificationRecipients(task.project_id, deps.recipients);
  const { send, skipped } = await filterSuppressedRecipients(all, scopes, deps.preferences);

  const rawDescription = stripDevnotesMeta(task.description) || "";
  const descriptionText = richTextToPlainText(rawDescription).trim();
  const videos = parseProofVideos(task.description).map((v) => ({
    watchUrl: v.watchUrl,
    caption: v.caption,
    steps: v.steps,
  }));
  const reportUrl = reportUrlFrom(meta, options.taskLink);
  const sendFn = deps.send ?? sendEmailMessage;

  let sent = 0;
  for (const r of send as RecipientProfile[]) {
    const email = r.email as string;
    const links = linksFor(scopes, email, r.id);
    if (!links.length) continue; // no signing secret: never send without unsubscribe
    const typeLink = links[0].url;
    const name = `${r.first_name || ""} ${r.last_name || ""}`.trim() || r.display_name || email;
    const msg = renderDevnoteEmail({
      task,
      projectName: options.projectName,
      reporterName,
      unauthenticated,
      reportUrl,
      videos,
      descriptionText,
      recipientName: name,
      unsubscribeLinks: links,
    });
    try {
      await sendFn({
        to: email,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        headers: {
          "List-Unsubscribe": `<${typeLink}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      });
      sent += 1;
    } catch (error) {
      console.error("DevNote notify-all send failed", { taskId: task.id, error });
    }
  }
  return { sent, skipped: skipped.length };
}

function linksFor(scopes: NotificationScope[], email: string, profileId: string) {
  const out: { label: string; url: string }[] = [];
  for (const s of scopes) {
    const token = sealUnsubscribeToken({
      email,
      scopeType: s.scopeType,
      scopeId: s.scopeId,
      profileId,
    });
    if (!token) return [];
    out.push({ label: s.label, url: unsubscribeUrl(token) });
  }
  return out;
}
