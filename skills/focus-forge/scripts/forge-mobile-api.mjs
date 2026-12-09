#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_COLOR = "#6B7280";

function printUsage() {
  console.error(`Usage:
  forge-mobile-api.mjs search organizations [--query <text>]
  forge-mobile-api.mjs create organization --name <name> [--color <hex>]
  forge-mobile-api.mjs search projects --organization-id <id> [--query <text>]
  forge-mobile-api.mjs create project --organization-id <id> --name <name> [--color <hex>]
  forge-mobile-api.mjs search task-lists --project-id <id> [--query <text>]
  forge-mobile-api.mjs create task-list --project-id <id> --name <name>
  forge-mobile-api.mjs search tasks --project-id <id> [--query <text>]
  forge-mobile-api.mjs create task --project-id <id> --name <name> [--section-id <id>] [--description <text>] [--priority <1-4>] [--due-date <YYYY-MM-DD>] [--due-time <HH:MM[:SS]>] [--parent-id <id>]
  forge-mobile-api.mjs complete task --id <task-id>
  forge-mobile-api.mjs reopen task --id <task-id>
  forge-mobile-api.mjs update task --id <task-id> [--name <text>] [--description <text>] [--priority <1-4>] [--due-date <YYYY-MM-DD>] [--due-time <HH:MM[:SS]>] [--section-id <id>] [--completed <true|false>]`);
}

function parseArgs(argv) {
  const [action, entity, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected argument: ${token}`);
    }
    const key = token.slice(2);
    const value = rest[i + 1];
    if (!value || value.startsWith("--")) {
      flags[key] = true;
      continue;
    }
    flags[key] = value;
    i += 1;
  }
  return { action, entity, flags };
}

function loadDotenvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function loadEnv() {
  loadDotenvFile(path.join(os.homedir(), ".codex", ".env"));
  const baseUrl = process.env.FORGE_BASE_URL?.trim();
  const token = process.env.FORGE_PAT?.trim();

  if (!baseUrl) {
    throw new Error("Missing FORGE_BASE_URL. Set it in the environment or ~/.codex/.env.");
  }
  if (!token) {
    throw new Error("Missing FORGE_PAT. Set it in the environment or ~/.codex/.env.");
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    token,
  };
}

async function requestJson({ method, pathname, query, body }) {
  const { baseUrl, token } = loadEnv();
  const url = new URL(`${baseUrl}${pathname}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
  }

  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message =
      payload?.error?.message ||
      payload?.message ||
      `${response.status} ${response.statusText}`;
    const err = new Error(message);
    err.status = response.status;
    err.payload = payload;
    throw err;
  }

  return payload;
}

function normalizeQuery(value) {
  return String(value || "").trim().toLowerCase();
}

function sortByQuery(items, getText, query) {
  if (!query) return items;
  const q = normalizeQuery(query);
  return [...items].sort((a, b) => {
    const aText = normalizeQuery(getText(a));
    const bText = normalizeQuery(getText(b));
    const aExact = aText === q ? 0 : 1;
    const bExact = bText === q ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const aStarts = aText.startsWith(q) ? 0 : 1;
    const bStarts = bText.startsWith(q) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    return aText.localeCompare(bText);
  });
}

function filterByQuery(items, fields, query) {
  if (!query) return items;
  const q = normalizeQuery(query);
  return items.filter((item) =>
    fields.some((field) => normalizeQuery(item[field]).includes(q)),
  );
}

function unwrapData(payload) {
  if (payload && typeof payload === "object" && "data" in payload) {
    return payload.data;
  }
  return payload;
}

async function searchOrganizations(flags) {
  const payload = await requestJson({
    method: "GET",
    pathname: "/api/mobile/organizations",
  });
  const items = Array.isArray(unwrapData(payload)) ? unwrapData(payload) : [];
  return sortByQuery(filterByQuery(items, ["name"], flags.query), (item) => item.name, flags.query);
}

async function createOrganization(flags) {
  if (!flags.name) throw new Error("Missing --name");
  const payload = await requestJson({
    method: "POST",
    pathname: "/api/mobile/organizations",
    body: {
      name: String(flags.name).trim(),
      color: flags.color || DEFAULT_COLOR,
    },
  });
  return unwrapData(payload);
}

async function searchProjects(flags) {
  if (!flags["organization-id"]) throw new Error("Missing --organization-id");
  const payload = await requestJson({
    method: "GET",
    pathname: "/api/mobile/projects",
    query: {
      organizationId: flags["organization-id"],
    },
  });
  const items = Array.isArray(unwrapData(payload)) ? unwrapData(payload) : [];
  return sortByQuery(filterByQuery(items, ["name"], flags.query), (item) => item.name, flags.query);
}

async function createProject(flags) {
  if (!flags["organization-id"]) throw new Error("Missing --organization-id");
  if (!flags.name) throw new Error("Missing --name");
  const payload = await requestJson({
    method: "POST",
    pathname: "/api/mobile/projects",
    body: {
      organization_id: flags["organization-id"],
      name: String(flags.name).trim(),
      color: flags.color || DEFAULT_COLOR,
    },
  });
  return unwrapData(payload);
}

async function searchTaskLists(flags) {
  if (!flags["project-id"]) throw new Error("Missing --project-id");
  const payload = await requestJson({
    method: "GET",
    pathname: `/api/mobile/projects/${flags["project-id"]}/task-lists`,
  });
  const items = Array.isArray(unwrapData(payload)) ? unwrapData(payload) : [];
  return sortByQuery(filterByQuery(items, ["name"], flags.query), (item) => item.name, flags.query);
}

async function createTaskList(flags) {
  if (!flags["project-id"]) throw new Error("Missing --project-id");
  if (!flags.name) throw new Error("Missing --name");
  const payload = await requestJson({
    method: "POST",
    pathname: `/api/mobile/projects/${flags["project-id"]}/task-lists`,
    body: {
      name: String(flags.name).trim(),
    },
  });
  return unwrapData(payload);
}

async function searchTasks(flags) {
  if (!flags["project-id"]) throw new Error("Missing --project-id");
  const payload = await requestJson({
    method: "GET",
    pathname: "/api/mobile/tasks",
    query: {
      projectId: flags["project-id"],
    },
  });
  const items = Array.isArray(unwrapData(payload)) ? unwrapData(payload) : [];
  return sortByQuery(
    filterByQuery(items, ["name", "description"], flags.query),
    (item) => `${item.name} ${item.description || ""}`,
    flags.query,
  );
}

async function createTask(flags) {
  if (!flags["project-id"]) throw new Error("Missing --project-id");
  if (!flags.name) throw new Error("Missing --name");

  const body = {
    project_id: flags["project-id"],
    name: String(flags.name).trim(),
  };

  if (flags["section-id"]) body.section_id = flags["section-id"];
  if (flags.description) body.description = String(flags.description);
  if (flags.priority) body.priority = Number(flags.priority);
  if (flags["due-date"]) body.due_date = flags["due-date"];
  if (flags["due-time"]) body.due_time = flags["due-time"];
  if (flags["parent-id"]) body.parent_id = flags["parent-id"];

  const payload = await requestJson({
    method: "POST",
    pathname: "/api/mobile/tasks",
    body,
  });
  return unwrapData(payload);
}

async function updateTask(flags) {
  if (!flags.id) throw new Error("Missing --id");

  const body = {};
  if (flags.name !== undefined) body.name = String(flags.name).trim();
  if (flags.description !== undefined) body.description = String(flags.description);
  if (flags.priority !== undefined) body.priority = Number(flags.priority);
  if (flags["due-date"] !== undefined) body.due_date = flags["due-date"];
  if (flags["due-time"] !== undefined) body.due_time = flags["due-time"];
  if (flags["section-id"] !== undefined) body.section_id = flags["section-id"];
  if (flags["parent-id"] !== undefined) body.parent_id = flags["parent-id"];
  if (flags.completed !== undefined) {
    const completed = flags.completed === true || String(flags.completed).toLowerCase() === "true";
    body.completed = completed;
    body.completed_at = completed ? new Date().toISOString() : null;
  }

  if (Object.keys(body).length === 0) {
    throw new Error("Nothing to update: pass at least one field flag.");
  }

  const payload = await requestJson({
    method: "PATCH",
    pathname: `/api/mobile/tasks/${flags.id}`,
    body,
  });
  return unwrapData(payload);
}

async function completeTask(flags) {
  if (!flags.id) throw new Error("Missing --id");
  const payload = await requestJson({
    method: "PATCH",
    pathname: `/api/mobile/tasks/${flags.id}`,
    body: {
      completed: true,
      completed_at: new Date().toISOString(),
    },
  });
  return unwrapData(payload);
}

async function reopenTask(flags) {
  if (!flags.id) throw new Error("Missing --id");
  const payload = await requestJson({
    method: "PATCH",
    pathname: `/api/mobile/tasks/${flags.id}`,
    body: {
      completed: false,
      completed_at: null,
    },
  });
  return unwrapData(payload);
}

const handlers = {
  "search:organizations": searchOrganizations,
  "create:organization": createOrganization,
  "search:projects": searchProjects,
  "create:project": createProject,
  "search:task-lists": searchTaskLists,
  "create:task-list": createTaskList,
  "search:tasks": searchTasks,
  "create:task": createTask,
  "update:task": updateTask,
  "complete:task": completeTask,
  "reopen:task": reopenTask,
};

async function main() {
  try {
    const { action, entity, flags } = parseArgs(process.argv.slice(2));
    const key = `${action}:${entity}`;
    const handler = handlers[key];

    if (!handler) {
      printUsage();
      process.exitCode = 2;
      return;
    }

    const result = await handler(flags);
    console.log(JSON.stringify({ ok: true, data: result }, null, 2));
  } catch (error) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: {
            message: error.message,
            status: error.status || null,
            details: error.payload || null,
          },
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
  }
}

await main();
