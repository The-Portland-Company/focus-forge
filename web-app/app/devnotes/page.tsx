import type { Metadata } from "next";
import Link from "next/link";
import { Puzzle, Download, Chrome, Globe, ExternalLink } from "lucide-react";

export const metadata: Metadata = {
  title: "DevNotes Browser Extension — Focus Forge",
  description:
    "Install the DevNotes recorder as a browser extension for Chrome, Safari, and BrowserOS Neo to capture bugs and user stories into Focus Forge on any site.",
};

const ZIP = "/downloads/devnotes-extension-0.1.0.zip";
const VERSION = "0.1.0";

const steps = [
  "Download and unzip the extension below.",
  "Open your browser's extensions page (chrome://extensions in Chrome / BrowserOS Neo).",
  'Enable "Developer mode", then click "Load unpacked" and choose the unzipped folder.',
  "Open the extension's Options and paste your Focus Forge URL and personal access token.",
  'Visit a site, open the toolbar popup, and click "Link this site" to a Focus Forge project.',
  "The DevNotes recorder appears bottom-right — record bugs and user stories straight into Forge.",
];

export default function DevNotesExtensionPage() {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-3xl px-6 py-12">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-600/20 text-blue-400">
            <Puzzle className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">DevNotes browser extension</h1>
            <p className="text-sm text-zinc-400">
              Record bugs and user stories into Focus Forge on any site — v{VERSION}
            </p>
          </div>
        </div>

        <p className="mt-6 text-zinc-300">
          The DevNotes recorder, as a browser extension. It detects when the site you are on matches a
          Focus Forge Organization and Project, lets you link it, and adds the standard record controls
          so you can capture bugs and user stories directly into Forge — on sites that do not embed the
          DevNotes widget.
        </p>

        <div className="mt-8 flex flex-wrap gap-3">
          <a
            href={ZIP}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors"
          >
            <Download className="h-4 w-4" />
            Download v{VERSION} (.zip)
          </a>
          <a
            href="https://github.com/The-Portland-Company/devnotes-extension/releases/latest"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 px-4 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-900 transition-colors"
          >
            <ExternalLink className="h-4 w-4" />
            Releases
          </a>
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-3">
          {[
            { icon: Chrome, label: "Chrome", note: "Load unpacked" },
            { icon: Globe, label: "BrowserOS Neo", note: "Load unpacked" },
            { icon: Globe, label: "Safari", note: "Xcode wrap (build:safari)" },
          ].map(({ icon: Icon, label, note }) => (
            <div key={label} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
              <Icon className="h-5 w-5 text-zinc-400" />
              <div className="mt-2 font-medium">{label}</div>
              <div className="text-xs text-zinc-500">{note}</div>
            </div>
          ))}
        </div>

        <h2 className="mt-12 text-lg font-semibold">Install</h2>
        <ol className="mt-4 space-y-3">
          {steps.map((step, i) => (
            <li key={i} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-xs font-medium text-zinc-300">
                {i + 1}
              </span>
              <span className="text-zinc-300">{step}</span>
            </li>
          ))}
        </ol>

        <div className="mt-10 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 text-sm text-zinc-400">
          <p className="font-medium text-zinc-200">Your token stays on your device.</p>
          <p className="mt-1">
            The personal access token is stored only in the extension&apos;s local storage and is used
            by the extension&apos;s background worker to talk to Focus Forge. Web pages never receive it.
            Add an organization API key in Options to enable screenshot and screen-recording capture.
          </p>
        </div>

        <div className="mt-8">
          <Link href="/settings" className="text-sm text-zinc-500 hover:text-zinc-300">
            ← Back to settings
          </Link>
        </div>
      </div>
    </div>
  );
}
