"use client";

import { useCallback, useEffect, useState } from "react";
import {
  X,
  Copy,
  Check,
  Loader2,
  Lock,
  Trash2,
  Link as LinkIcon,
  FileJson,
  ExternalLink,
} from "lucide-react";
import { formatDate } from "@/lib/format-date";
import {
  MODAL_INSET_CLASS,
  ModalMinimizeButton,
  ModalResizeHandle,
  useModalWindow,
} from "@/components/ui/modal-window";

interface ProjectShare {
  id: string;
  project_id: string;
  token: string;
  allow_public: boolean;
  permission: "read" | "write";
  expires_at: string | null;
  created_at: string;
  revoked_at: string | null;
  has_passcode: boolean;
}

interface ReportLink {
  id: string;
  created_at: string;
  expires_at: string | null;
  last_viewed_at: string | null;
  access_mode: ReportAccessMode;
  allowed_emails: string[];
  has_passcode: boolean;
}

type ReportAccessMode = "members" | "emails" | "passcode" | "public";

const REPORT_MODE_LABEL: Record<ReportAccessMode, string> = {
  members: "Signed-in members of this project",
  emails: "Specific email addresses (signed in)",
  passcode: "Anyone with the link and a passcode",
  public: "Anyone with the link",
};

const REPORT_MODE_HINT: Record<ReportAccessMode, string> = {
  members: "Must be signed in to Focus Forge and belong to this project or its organization.",
  emails: "Must be signed in with a verified email on the list. Members can also open it.",
  passcode: "Shows a passcode form. Members and listed emails can also open it. The passcode cannot be read back later.",
  public: "No sign-in. Email addresses, phone numbers and signatures are hidden from quoted emails.",
};

function ReportAccessFields(props: {
  mode: ReportAccessMode;
  emails: string;
  passcode: string;
  hasPasscode?: boolean;
  onMode: (m: ReportAccessMode) => void;
  onEmails: (v: string) => void;
  onPasscode: (v: string) => void;
}) {
  const { mode } = props;
  return (
    <div className="space-y-2">
      <select
        value={mode}
        onChange={(e) => props.onMode(e.target.value as ReportAccessMode)}
        aria-label="Who can open this report"
        className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-2 text-sm text-white"
      >
        {(Object.keys(REPORT_MODE_LABEL) as ReportAccessMode[]).map((m) => (
          <option key={m} value={m}>
            {REPORT_MODE_LABEL[m]}
          </option>
        ))}
      </select>
      <p className="text-[11px] text-zinc-500">{REPORT_MODE_HINT[mode]}</p>
      {(mode === "emails" || mode === "passcode") && (
        <textarea
          value={props.emails}
          onChange={(e) => props.onEmails(e.target.value)}
          aria-label="Allowed email addresses, one per line"
          placeholder="client@example.com (one per line)"
          rows={3}
          className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-xs text-white"
        />
      )}
      {mode === "passcode" && (
        <input
          type="password"
          autoComplete="new-password"
          value={props.passcode}
          onChange={(e) => props.onPasscode(e.target.value)}
          aria-label="Passcode"
          placeholder={props.hasPasscode ? "Passcode is set. Type a new one to replace it" : "Passcode (8 or more characters)"}
          className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-xs text-white"
        />
      )}
    </div>
  );
}

function parseEmailLines(v: string): string[] {
  return v
    .split(/[\n,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

interface ProjectShareModalProps {
  isOpen: boolean;
  projectId: string;
  projectName: string;
  dateFormat?: string;
  onClose: () => void;
}

export function ProjectShareModal({
  isOpen,
  projectId,
  projectName,
  dateFormat,
  onClose,
}: ProjectShareModalProps) {
  const modalWindow = useModalWindow({
    title: "Share project",
    onRequestClose: onClose,
  });
  const [shares, setShares] = useState<ProjectShare[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Create-form state
  const [passcode, setPasscode] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [allowPublic, setAllowPublic] = useState(true);
  const [jsonCopied, setJsonCopied] = useState(false);
  const aiExportPath = `/projects/${projectId}/ai-export`;
  const copyJsonLink = async () => {
    const url =
      typeof window === "undefined"
        ? aiExportPath
        : new URL(aiExportPath, window.location.origin).toString();
    try {
      await navigator.clipboard.writeText(url);
      setJsonCopied(true);
      window.setTimeout(() => setJsonCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };
  const [permission, setPermission] = useState<"read" | "write">("read");

  // Client report links (read-only, no sign-in). The raw token is only known
  // right after creation, so it lives in memory here and is never refetched.
  const [reportLinks, setReportLinks] = useState<ReportLink[]>([]);
  const [reportBusy, setReportBusy] = useState(false);
  const [newReportUrl, setNewReportUrl] = useState<string | null>(null);
  const [reportCopied, setReportCopied] = useState(false);
  const [reportExpiryDays, setReportExpiryDays] = useState("");
  const [newMode, setNewMode] = useState<ReportAccessMode>("members");
  const [newEmails, setNewEmails] = useState("");
  const [newPasscode, setNewPasscode] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editMode, setEditMode] = useState<ReportAccessMode>("members");
  const [editEmails, setEditEmails] = useState("");
  const [editPasscode, setEditPasscode] = useState("");

  const saveReportAccess = async (link: ReportLink) => {
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/report-links/${link.id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          access_mode: editMode,
          allowed_emails: parseEmailLines(editEmails),
          ...(editPasscode ? { passcode: editPasscode } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error || "Failed to update report link");
      setReportLinks((prev) => prev.map((l) => (l.id === link.id ? payload.link : l)));
      setEditing(null);
      setEditPasscode("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update report link");
    }
  };

  const loadReportLinks = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/report-links`, {
        credentials: "include",
      });
      if (!res.ok) return; // not an owner/manager: section just stays empty
      const payload = await res.json();
      setReportLinks(payload.links || []);
    } catch {
      /* non-fatal */
    }
  }, [projectId]);

  const createReportLink = async () => {
    setReportBusy(true);
    setError(null);
    try {
      const days = Number(reportExpiryDays);
      const res = await fetch(`/api/projects/${projectId}/report-links`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expires_in_days: days > 0 ? days : undefined,
          access_mode: newMode,
          allowed_emails: parseEmailLines(newEmails),
          ...(newPasscode ? { passcode: newPasscode } : {}),
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload?.error || "Failed to create report link");
      setNewReportUrl(`${window.location.origin}${payload.path}`);
      setReportCopied(false);
      setReportLinks((prev) => [payload.link, ...prev]);
      setNewPasscode("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create report link");
    } finally {
      setReportBusy(false);
    }
  };

  const revokeReportLink = async (linkId: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/report-links/${linkId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload?.error || "Failed to revoke report link");
      }
      setReportLinks((prev) => prev.filter((l) => l.id !== linkId));
      setNewReportUrl(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to revoke report link");
    }
  };

  const copyReportUrl = async () => {
    if (!newReportUrl) return;
    try {
      await navigator.clipboard.writeText(newReportUrl);
      setReportCopied(true);
      window.setTimeout(() => setReportCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const shareUrl = useCallback(
    (token: string) => `${origin}/share/${token}`,
    [origin],
  );

  const loadShares = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/shares`, {
        credentials: "include",
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload?.error || "Failed to load links");
      setShares(payload.shares || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load links");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!isOpen) return;
    loadShares();
    void loadReportLinks();
  }, [isOpen, loadShares, loadReportLinks]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const handleCreate = async () => {
    setCreating(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/shares`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          passcode: passcode.trim() || undefined,
          expires_at: expiresAt || undefined,
          allow_public: allowPublic,
          permission,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload?.error || "Failed to create link");
      setShares((prev) => [payload.share, ...prev]);
      setPasscode("");
      setExpiresAt("");
      setAllowPublic(true);
      setPermission("read");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create link");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (shareId: string) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${projectId}/shares/${shareId}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload?.error || "Failed to revoke link");
      }
      setShares((prev) => prev.filter((s) => s.id !== shareId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to revoke link");
    }
  };

  const handleCopy = async (share: ProjectShare) => {
    try {
      await navigator.clipboard.writeText(shareUrl(share.token));
      setCopiedId(share.id);
      setTimeout(() => setCopiedId((cur) => (cur === share.id ? null : cur)), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (!isOpen) return null;

  if (modalWindow.minimized) return null;

  return (
    <div className={`fixed ${MODAL_INSET_CLASS} z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm`}>
      <div
        ref={modalWindow.panelRef}
        style={{ ...modalWindow.panelStyle, ...modalWindow.sizeStyle, position: "relative" }} className="w-full max-w-2xl rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl max-h-full flex flex-col">
        <div
          {...modalWindow.dragHandleProps}
          aria-hidden
          className="absolute inset-x-0 top-0 z-0 h-12 rounded-t-xl"
        />
        <ModalMinimizeButton
          onMinimize={modalWindow.minimize}
          className="absolute right-12 top-4 z-20"
        />
        <ModalResizeHandle handleProps={modalWindow.resizeHandleProps} />
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Share project</h2>
            <p className="text-xs text-zinc-500">{projectName}</p>
          </div>
          <button
            onClick={onClose}
            className="rounded p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 transition-colors"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-6 p-5 overflow-y-auto">
          {error && (
            <div className="rounded-lg border border-red-800 bg-red-950/40 px-3 py-2 text-sm text-red-300">
              {error}
            </div>
          )}

          {/* AI export (JSON) — moved here from the project header toolbar. */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium text-zinc-300">
              AI export (JSON)
            </h3>
            <p className="text-xs text-zinc-500">
              A machine-readable snapshot of this project for AI tools.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void copyJsonLink()}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 transition-colors hover:border-zinc-600 hover:text-white"
              >
                {jsonCopied ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <LinkIcon className="h-4 w-4" />
                )}
                {jsonCopied ? "Copied!" : "Copy JSON link"}
              </button>
              <a
                href={aiExportPath}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 transition-colors hover:border-zinc-600 hover:text-white"
              >
                <FileJson className="h-4 w-4" />
                Open JSON page
                <ExternalLink className="h-3.5 w-3.5 text-zinc-500" />
              </a>
            </div>
          </div>

          <div className="h-px bg-zinc-800" />

          {/* Client report link: read-only, no sign-in, minimal page */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium text-zinc-300">
              Client report link
            </h3>
            <p className="text-xs text-zinc-500">
              A minimal read-only page showing what the client asked for and
              what was done. Choose who can open it. The link is shown once,
              so copy it now.
            </p>
            <ReportAccessFields
              mode={newMode}
              emails={newEmails}
              passcode={newPasscode}
              onMode={setNewMode}
              onEmails={setNewEmails}
              onPasscode={setNewPasscode}
            />
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={reportExpiryDays}
                onChange={(e) => setReportExpiryDays(e.target.value)}
                aria-label="Report link expiry"
                className="rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-2 text-sm text-white"
              >
                <option value="">No expiry</option>
                <option value="7">Expires in 7 days</option>
                <option value="30">Expires in 30 days</option>
                <option value="90">Expires in 90 days</option>
              </select>
              <button
                type="button"
                onClick={() => void createReportLink()}
                disabled={reportBusy}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 transition-colors hover:border-zinc-600 hover:text-white disabled:opacity-60"
              >
                {reportBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <LinkIcon className="h-4 w-4" />
                )}
                Create report link
              </button>
            </div>
            {newReportUrl && (
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={newReportUrl}
                  aria-label="New report link"
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300"
                />
                <button
                  type="button"
                  onClick={() => void copyReportUrl()}
                  className="rounded border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-300 hover:text-white transition-colors"
                  aria-label="Copy report link"
                  title="Copy report link"
                >
                  {reportCopied ? (
                    <Check className="h-4 w-4 text-green-400" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}
            {reportLinks.length > 0 && (
              <ul className="space-y-2">
                {reportLinks.map((link) => (
                  <li
                    key={link.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2 text-[11px] text-zinc-500"
                  >
                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                        {REPORT_MODE_LABEL[link.access_mode]}
                        {link.access_mode === "emails" || link.access_mode === "passcode"
                          ? ` · ${link.allowed_emails.length} email${link.allowed_emails.length === 1 ? "" : "s"}`
                          : ""}
                        {link.access_mode === "passcode" && link.has_passcode ? " · passcode set" : ""}
                        <br />
                        Created {formatDate(link.created_at, dateFormat)}
                        {" · "}
                        {link.expires_at
                          ? `Expires ${formatDate(link.expires_at, dateFormat)}`
                          : "No expiry"}
                        {" · "}
                        {link.last_viewed_at
                          ? `Last viewed ${formatDate(link.last_viewed_at, dateFormat)}`
                          : "Not viewed yet"}
                      </div>
                      {editing === link.id ? (
                        <div className="space-y-2">
                          <ReportAccessFields
                            mode={editMode}
                            emails={editEmails}
                            passcode={editPasscode}
                            hasPasscode={link.has_passcode}
                            onMode={setEditMode}
                            onEmails={setEditEmails}
                            onPasscode={setEditPasscode}
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => void saveReportAccess(link)}
                              className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-zinc-200 hover:text-white"
                            >
                              Save access
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditing(null)}
                              className="rounded border border-zinc-800 px-2 py-1 text-zinc-400 hover:text-white"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(link.id);
                            setEditMode(link.access_mode);
                            setEditEmails(link.allowed_emails.join("\n"));
                            setEditPasscode("");
                          }}
                          className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-zinc-300 hover:text-white"
                        >
                          Change who can open
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void revokeReportLink(link.id)}
                      className="rounded border border-zinc-700 bg-zinc-800 p-1.5 text-red-400 hover:text-red-300 transition-colors"
                      aria-label="Revoke report link"
                      title="Revoke report link"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="h-px bg-zinc-800" />

          {/* Create a link */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium text-zinc-300">
              Create a public link
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1">
                  Passcode (optional)
                </label>
                <input
                  type="text"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Leave blank for none"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-white placeholder:text-zinc-600 focus:border-[rgb(var(--theme-primary-rgb))] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1">
                  Expires (optional)
                </label>
                <input
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-white focus:border-[rgb(var(--theme-primary-rgb))] focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Access
              </label>
              <div className="flex gap-2">
                {([
                  { value: "read", label: "Can view", hint: "Read only" },
                  { value: "write", label: "Can edit", hint: "Tick off and add tasks" },
                ] as const).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setPermission(opt.value)}
                    aria-pressed={permission === opt.value}
                    className={`flex-1 rounded-lg border px-3 py-2 text-left transition-colors ${
                      permission === opt.value
                        ? "border-[rgb(var(--theme-primary-rgb))] bg-zinc-800 text-white"
                        : "border-zinc-700 bg-zinc-800/40 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <span className="block text-sm font-medium">{opt.label}</span>
                    <span className="block text-[11px] text-zinc-500">
                      {opt.hint}
                    </span>
                  </button>
                ))}
              </div>
              {permission === "write" && (
                <p className="mt-1.5 text-[11px] text-amber-400/90">
                  Anyone with this link can change tasks without signing in.
                  Consider setting a passcode.
                </p>
              )}
            </div>
            <label className="flex items-center gap-2 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={allowPublic}
                onChange={(e) => setAllowPublic(e.target.checked)}
                className="accent-[rgb(var(--theme-primary-rgb))]"
              />
              Anyone with the link (and passcode, if set) can view without
              signing in
            </label>
            <div className="flex justify-end">
              <button
                onClick={handleCreate}
                disabled={creating}
                className="flex items-center gap-1.5 rounded-lg bg-theme-gradient px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
              >
                {creating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <LinkIcon className="h-4 w-4" />
                )}
                Create link
              </button>
            </div>
          </div>

          {/* Existing links */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium text-zinc-300">Active links</h3>
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : shares.length === 0 ? (
              <p className="text-sm text-zinc-500">No active share links yet.</p>
            ) : (
              <ul className="space-y-3">
                {shares.map((share) => (
                  <li
                    key={share.id}
                    className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={shareUrl(share.token)}
                        className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300"
                      />
                      <button
                        onClick={() => handleCopy(share)}
                        className="rounded border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-300 hover:text-white transition-colors"
                        aria-label="Copy link"
                        title="Copy link"
                      >
                        {copiedId === share.id ? (
                          <Check className="h-4 w-4 text-green-400" />
                        ) : (
                          <Copy className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        onClick={() => handleRevoke(share.id)}
                        className="rounded border border-zinc-700 bg-zinc-800 p-1.5 text-red-400 hover:text-red-300 transition-colors"
                        aria-label="Revoke link"
                        title="Revoke link"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                          share.permission === "write"
                            ? "bg-zinc-800 text-emerald-300"
                            : "bg-zinc-800 text-zinc-400"
                        }`}
                      >
                        {share.permission === "write" ? "Can edit" : "View only"}
                      </span>
                      {share.has_passcode && (
                        <span className="inline-flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-amber-300">
                          <Lock className="h-3 w-3" /> Passcode
                        </span>
                      )}
                      {share.expires_at ? (
                        <span>
                          Expires {formatDate(share.expires_at, dateFormat)}
                        </span>
                      ) : (
                        <span>No expiry</span>
                      )}
                      <span>
                        Created {formatDate(share.created_at, dateFormat)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
