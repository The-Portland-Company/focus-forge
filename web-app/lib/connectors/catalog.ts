/**
 * Entries shown in Settings -> Connectors. Distinct from the `connectors`
 * table (sync connectors like Politogy Specs): these are product add-ons an
 * organization can register or install.
 */

export const DEVNOTES_SALES_URL = "https://focusforge.dev/#devnotes";

export interface ConnectorCatalogEntry {
  id: "snap-shoot-share" | "devnotes";
  name: string;
  description: string;
}

export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  {
    id: "snap-shoot-share",
    name: "Snap, Shoot, Share",
    description:
      "Prepaid media storage for proof screenshots and screen recordings. Each organization registers its own account and keeps a balance.",
  },
  {
    id: "devnotes",
    name: "DevNotes",
    description:
      "Capture bugs and feedback straight from your live site, with a screenshot or recording, into Forge tasks.",
  },
];
