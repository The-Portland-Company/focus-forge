"use client";

import { useCallback, useMemo, useState, useEffect } from "react";
import { Task, Project, User } from "@/lib/types";
import { ProjectQuickPicker } from "@/components/project-quick-picker";
import { TaskContextMenu } from "@/components/task-context-menu";
import { Tooltip } from "@/components/tooltip";
import {
  Circle,
  CheckCircle2,
  Calendar,
  CalendarX2,
  Clock,
  Flag,
  Trash2,
  Edit,
  ChevronRight,
  ChevronDown,
  Link2,
  AlertCircle,
  Repeat2,
  Hash,
  ListTree,
  CornerDownRight,
  Square,
  CheckSquare,
  Loader2,
  AlignLeft,
  MessageCircle,
  Mail,
  StickyNote,
  Sparkles,
  UserCheck,
  Cpu,
  ShoppingCart,
  ExternalLink,
  Spline,
} from "lucide-react";
import {
  isSupply,
  supplyPrice,
  supplyQuantity,
  supplyVendor,
  supplyLineTotal,
  taskDisplayName,
  parseSupplyVendor,
  formatCurrency,
  formatQuantity,
} from "@/lib/supply";
import { RollupSubtotal } from "@/components/rollup-subtotal";
import { isAiCreatedTask } from "@/lib/email-inbox/ai-task-origin";
import { format, addDays } from "date-fns";
import { getStartOfDay, isToday, isOverdue } from "@/lib/date-utils";
import { formatRecurringLabel } from "@/lib/recurring-utils";
import { compareScheduledFirst } from "@/lib/task-sort";
import { getBlockedTaskIds, getBlockingTasks } from "@/lib/dependency-utils";
import {
  useDependencyLinkDrag,
  DependencyLinkOverlay,
} from "@/components/dependency-link-overlay";
import { UserAvatar } from "@/components/user-avatar";
import { DominoBadge } from "@/components/domino-badge";
import { TaskSourceIcon } from "@/components/task-source-icon";
import { UnauthenticatedBadge } from "@/components/unauthenticated-badge";
import type { DominoTaskSummary } from "@/lib/daily-plan/types";
import * as Popover from "@radix-ui/react-popover";

interface TaskListProps {
  tasks: Task[];
  allTasks?: Task[]; // For dependency checking
  projects?: Project[]; // For showing project names
  members?: User[]; // Assignable people (org + project members) for reassignment
  tags?: Task["tagBadges"];
  currentUserId?: string; // For hiding "me" avatar
  priorityColor?: string; // User's custom priority color (defaults to green)
  showCompleted?: boolean;
  // Global "show staging/production completion indicator" setting (default on).
  // A per-project override (project.showEnvIndicator) wins when not null.
  showEnvIndicator?: boolean;
  // Project pages: tasks with BOTH a due date and a due time sort first,
  // chronologically; all other tasks keep their manual drag order after them.
  scheduledFirst?: boolean;
  completedAccordionKey?: string; // localStorage key for persisting completed state
  revealActionsOnHover?: boolean;
  uniformDueBadgeWidth?: boolean;
  dueDateLayout?: "inline" | "below" | "right";
  bulkSelectMode?: boolean;
  selectedTaskIds?: Set<string>;
  loadingTaskIds?: Set<string>; // Tasks currently being processed
  animatingOutTaskIds?: Set<string>; // Tasks animating out after processing
  optimisticCompletedIds?: Set<string>; // Tasks optimistically marked as completed
  deletingTaskIds?: Set<string>; // Tasks currently being deleted (loader + breathe)
  savingTaskIds?: Set<string>; // Tasks whose edit is being saved in the background (spinner)
  recentlySavedTaskIds?: Set<string>; // Tasks that just saved successfully (fading green check)
  freshlyUpdatedTaskIds?: Set<string>; // Tasks new/changed from a background refetch (fading green row)
  emailThreadIdByTaskId?: Record<string, string>; // task id -> linked email thread id
  aiCreatedByTaskId?: Record<
    string,
    { threadId: string; generatedBy: string; rationale: string | null }
  >; // task id -> AI-origin info for tasks the AI created from an email
  emailSenderByTaskId?: Record<string, string>; // task id -> sender email of source thread
  onOpenAiRationale?: (args: {
    taskId: string;
    taskName: string;
    threadId: string;
    rationale: string | null;
  }) => void;
  dominoByTaskId?: Record<string, DominoTaskSummary>; // task id -> compact domino summary
  dominoRationaleByTaskId?: Record<string, string>; // task id -> AI domino rationale
  onOpenEmailThread?: (threadId: string) => void;
  onAddDependency?: (task: Task) => void;
  // Persist a drag-created dependency edge: source becomes blocked by target.
  // Resolves true on success, false on failure (drives toast + rollback).
  onLinkDependency?: (sourceId: string, targetId: string) => Promise<boolean>;
  showDescriptions?: boolean; // show description excerpts under all tasks
  enableDueDateQuickEdit?: boolean;
  onTaskFocus?: (taskId: string) => void;
  onTaskUpdate?: (
    taskId: string,
    updates: Partial<Task>,
  ) => Promise<void> | void;
  onTaskToggle: (taskId: string) => void;
  onTaskEdit: (task: Task) => void;
  onTaskDelete: (taskId: string) => void;
  onTaskSelect?: (taskId: string, event?: React.MouseEvent) => void;
}

// Default priority colors - shades of red (brighter = higher priority)
const getDefaultPriorityColors = () => ({
  1: "#ef4444", // red-500 - brightest (highest priority)
  2: "#f87171", // red-400
  3: "#fca5a5", // red-300
  4: "#fecaca", // red-200 - lightest (lowest priority)
});

// Standard priority colors for flag icons (distinct colors per level)
const STANDARD_PRIORITY_FLAG_COLORS: Record<number, string> = {
  1: "#ef4444", // red - urgent
  2: "#f97316", // orange - high
  3: "#3b82f6", // blue - medium
  4: "#6b7280", // gray - low
};

// Generate priority colors based on a base hue
const generatePriorityColors = (baseColor: string) => {
  // If it's a hex color, use it to generate shades
  if (baseColor.startsWith("#")) {
    // Convert hex to HSL to generate shades
    const hex = baseColor.replace("#", "");
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0,
      s = 0,
      l = (max + min) / 2;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r:
          h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
          break;
        case g:
          h = ((b - r) / d + 2) / 6;
          break;
        case b:
          h = ((r - g) / d + 4) / 6;
          break;
      }
    }

    // Generate 4 shades with same hue, varying saturation and lightness
    const hslToHex = (h: number, s: number, l: number) => {
      const hue2rgb = (p: number, q: number, t: number) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      };
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      const r = Math.round(hue2rgb(p, q, h + 1 / 3) * 255);
      const g = Math.round(hue2rgb(p, q, h) * 255);
      const b = Math.round(hue2rgb(p, q, h - 1 / 3) * 255);
      return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    };

    return {
      1: hslToHex(h, Math.min(s * 1.2, 1), 0.45), // brightest (highest priority)
      2: hslToHex(h, s, 0.55),
      3: hslToHex(h, s * 0.8, 0.65),
      4: hslToHex(h, s * 0.6, 0.75), // lightest (lowest priority)
    };
  }
  return getDefaultPriorityColors();
};

// Overdue colors - graduated shades of red (darker = more overdue)
const getOverdueColor = (dueDate: string) => {
  const due = new Date(dueDate);
  due.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const daysOverdue = Math.floor(
    (today.getTime() - due.getTime()) / (1000 * 60 * 60 * 24),
  );

  if (daysOverdue <= 0) return null; // Not overdue
  if (daysOverdue === 1) return "#fca5a5"; // red-300 - lightest
  if (daysOverdue === 2) return "#f87171"; // red-400
  if (daysOverdue === 3) return "#ef4444"; // red-500
  if (daysOverdue <= 7) return "#dc2626"; // red-600
  if (daysOverdue <= 14) return "#b91c1c"; // red-700
  if (daysOverdue <= 21) return "#991b1b"; // red-800
  return "#7f1d1d"; // red-900 - darkest (4+ weeks)
};

export function TaskList({
  tasks,
  allTasks,
  projects,
  members,
  tags,
  currentUserId,
  priorityColor,
  showCompleted = false,
  showEnvIndicator = true,
  scheduledFirst = false,
  completedAccordionKey,
  revealActionsOnHover = false,
  uniformDueBadgeWidth = false,
  dueDateLayout = "inline",
  bulkSelectMode = false,
  selectedTaskIds,
  loadingTaskIds,
  animatingOutTaskIds,
  optimisticCompletedIds,
  deletingTaskIds,
  savingTaskIds,
  recentlySavedTaskIds,
  freshlyUpdatedTaskIds,
  emailThreadIdByTaskId,
  aiCreatedByTaskId,
  emailSenderByTaskId,
  onOpenAiRationale,
  dominoByTaskId,
  dominoRationaleByTaskId,
  onOpenEmailThread,
  onAddDependency,
  onLinkDependency,
  showDescriptions = false,
  enableDueDateQuickEdit,
  onTaskFocus,
  onTaskUpdate,
  onTaskToggle,
  onTaskEdit,
  onTaskDelete,
  onTaskSelect,
}: TaskListProps) {
  // Generate priority colors based on user preference or default to green
  const priorityColors = useMemo(
    () =>
      priorityColor
        ? generatePriorityColors(priorityColor)
        : getDefaultPriorityColors(),
    [priorityColor],
  );
  const tagsById = useMemo(
    () => new Map((tags || []).map((tag) => [tag.id, tag] as const)),
    [tags],
  );
  const taskById = useMemo(
    () => new Map(tasks.map((task) => [task.id, task] as const)),
    [tasks],
  );
  const taskChildrenByParent = useMemo(() => {
    const childrenByParent = new Map<string, Task[]>();
    tasks.forEach((task) => {
      if (!task.parentId) return;
      const children = childrenByParent.get(task.parentId) || [];
      children.push(task);
      childrenByParent.set(task.parentId, children);
    });
    return childrenByParent;
  }, [tasks]);
  const blockedTaskIds = useMemo(
    () => (allTasks ? getBlockedTaskIds(allTasks) : new Set<string>()),
    [allTasks],
  );
  const {
    drag: linkDrag,
    flashIds: linkFlashIds,
    startLinkDrag,
  } = useDependencyLinkDrag({ allTasks, onLink: onLinkDependency });
  const [showCompletedTasks, setShowCompletedTasks] = useState(showCompleted);
  // Initialize with all parent task IDs so accordions start collapsed
  const [collapsedTasks, setCollapsedTasks] = useState<Set<string>>(() => {
    const parentIds = new Set<string>();
    tasks.forEach((task) => {
      if (task.parentId) {
        parentIds.add(task.parentId);
      }
    });
    return parentIds;
  });
  const [copiedTaskId, setCopiedTaskId] = useState<string | null>(null);
  const [expandedDescriptions, setExpandedDescriptions] = useState<Set<string>>(
    new Set(),
  );
  const [hasLoadedCompletedState, setHasLoadedCompletedState] = useState(false);
  const [quickEditTaskId, setQuickEditTaskId] = useState<string | null>(null);
  const [quickDueDate, setQuickDueDate] = useState("");
  const [quickDueTime, setQuickDueTime] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    task: Task;
    x: number;
    y: number;
  } | null>(null);

  // Load completed accordion state from localStorage
  useEffect(() => {
    if (completedAccordionKey && !hasLoadedCompletedState) {
      const saved = localStorage.getItem(
        `completedAccordion_${completedAccordionKey}`,
      );
      if (saved !== null) {
        setShowCompletedTasks(saved === "true");
      }
      setHasLoadedCompletedState(true);
    }
  }, [completedAccordionKey, hasLoadedCompletedState]);

  // Save completed accordion state to localStorage
  useEffect(() => {
    if (completedAccordionKey && hasLoadedCompletedState) {
      localStorage.setItem(
        `completedAccordion_${completedAccordionKey}`,
        showCompletedTasks.toString(),
      );
    }
  }, [showCompletedTasks, completedAccordionKey, hasLoadedCompletedState]);

  // Helper to get project acronym
  const getProjectAcronym = (name: string) => {
    const words = name.split(/\s+/);
    if (words.length === 1) {
      return name.substring(0, 2).toUpperCase();
    }
    return words
      .map((word) => word.charAt(0))
      .join("")
      .toUpperCase()
      .substring(0, 3);
  };

  const copyTaskId = async (taskId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      if (!navigator?.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(taskId);
      setCopiedTaskId(taskId);
      setTimeout(() => setCopiedTaskId(null), 1500);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const getRecurringTooltip = (pattern: string) => {
    return formatRecurringLabel(pattern);
  };

  // A completed supply stays in the main list (struck through and faded, and
  // deducted from the supply total) rather than dropping into the collapsed
  // "Completed" accordion — you still want to see what you've already acquired
  // alongside what's left. Ordinary completed tasks go to the accordion as before.
  const activeTasks = useMemo(
    () => tasks.filter((task) => !task.completed || isSupply(task as any)),
    [tasks],
  );
  const completedTasks = useMemo(
    () => tasks.filter((task) => task.completed && !isSupply(task as any)),
    [tasks],
  );

  const sortTasks = useCallback(
    (tasksToSort: Task[]) => {
      // Existing (manual) ordering: priority, then due date. Preserved as-is for
      // the "unscheduled" bucket so drag order / priority order still holds.
      const fallback = (a: Task, b: Task) => {
        // By priority (1 is highest)
        if (a.priority !== b.priority) {
          return a.priority - b.priority;
        }
        // Then by due date
        const aDueDate = (a as any).due_date ?? a.dueDate;
        const bDueDate = (b as any).due_date ?? b.dueDate;
        if (aDueDate && bDueDate) {
          return new Date(aDueDate).getTime() - new Date(bDueDate).getTime();
        }
        return 0;
      };

      // Project pages: float tasks that have BOTH a due date and a due time to
      // the top in chronological order; everything else keeps the order above.
      if (scheduledFirst) {
        return [...tasksToSort].sort((a, b) =>
          compareScheduledFirst(a, b, fallback),
        );
      }

      return [...tasksToSort].sort(fallback);
    },
    [scheduledFirst],
  );

  // Organize tasks hierarchically
  const organizeTasksHierarchically = useCallback((tasksToOrganize: Task[]): Task[] => {
    const taskIds = new Set(tasksToOrganize.map((task) => task.id));
    const rootTasks: Task[] = [];
    const sortedTasks: Task[] = [];

    // First, identify root tasks (no parent)
    tasksToOrganize.forEach((task) => {
      if (!task.parentId || !taskIds.has(task.parentId)) {
        rootTasks.push(task);
      }
    });

    // Sort root tasks
    const sortedRoots = sortTasks(rootTasks);

    // Build hierarchical structure
    const addTaskWithChildren = (task: Task) => {
      sortedTasks.push(task);

      // Skip children if task is collapsed
      if (!collapsedTasks.has(task.id)) {
        const children = (taskChildrenByParent.get(task.id) || []).filter(
          (child) => taskIds.has(child.id),
        );
        sortTasks(children).forEach((child) => {
          addTaskWithChildren(child);
        });
      }
    };

    sortedRoots.forEach((task) => {
      addTaskWithChildren(task);
    });

    return sortedTasks;
  }, [collapsedTasks, sortTasks, taskChildrenByParent]);

  const sortedActiveTasks = useMemo(
    () => organizeTasksHierarchically(activeTasks),
    [activeTasks, organizeTasksHierarchically],
  );
  const sortedCompletedTasks = useMemo(
    () => organizeTasksHierarchically(completedTasks),
    [completedTasks, organizeTasksHierarchically],
  );

  const formatFullDueDate = (
    date: string,
    time?: string,
    forceTime = false,
  ) => {
    const hasTimeInDate = date.includes("T");
    const dateOnly = hasTimeInDate ? date.split("T")[0] : date;
    const normalizedTime = time
      ? time.length === 5
        ? `${time}:00`
        : time
      : null;
    const hasTime = forceTime || !!normalizedTime || hasTimeInDate;
    const dateTime = normalizedTime
      ? `${dateOnly}T${normalizedTime}`
      : hasTimeInDate
        ? date
        : `${dateOnly}T00:00:00`;

    const parsed = new Date(dateTime);
    if (Number.isNaN(parsed.getTime())) {
      const fallback = getStartOfDay(dateOnly);
      const month = `${format(fallback, "MMM")}.`;
      const day = format(fallback, "do");
      const year = `'${format(fallback, "yy")}`;
      // Midnight is treated as "no time set" — suppress the time part.
      return `${month} ${day} ${year}`;
    }

    const month = `${format(parsed, "MMM")}.`;
    const day = format(parsed, "do");
    const year = `'${format(parsed, "yy")}`;
    // Suppress time display when it's exactly midnight (00:00) — our convention
    // for "no time set" — even if forceTime was requested.
    const isMidnight = parsed.getHours() === 0 && parsed.getMinutes() === 0;
    const timePart = hasTime && !isMidnight ? ` ${format(parsed, "h:mm a")}` : "";
    return `${month} ${day} ${year}${timePart}`;
  };

  const hasChildren = useCallback(
    (taskId: string) => (taskChildrenByParent.get(taskId)?.length || 0) > 0,
    [taskChildrenByParent],
  );

  // Every descendant (children, grandchildren, …) of a task, for its running
  // time/cost subtotal.
  const descendantsOf = useCallback(
    (taskId: string): Task[] => {
      const out: Task[] = [];
      const walk = (id: string) => {
        for (const child of taskChildrenByParent.get(id) || []) {
          out.push(child);
          walk(child.id);
        }
      };
      walk(taskId);
      return out;
    },
    [taskChildrenByParent],
  );

  const quickDateOptions = [
    { label: "Today", date: format(new Date(), "yyyy-MM-dd") },
    { label: "Tomorrow", date: format(addDays(new Date(), 1), "yyyy-MM-dd") },
    { label: "Next Week", date: format(addDays(new Date(), 7), "yyyy-MM-dd") },
  ];

  const openQuickEditor = (task: Task) => {
    const dueDate = (task as any).due_date || task.dueDate || "";
    const dueTime = (task as any).due_time || task.dueTime || "";
    setQuickDueDate(dueDate || "");
    setQuickDueTime(dueTime || "");
    setQuickEditTaskId(task.id);
  };

  const applyQuickDueDate = async (task: Task) => {
    if (!onTaskUpdate) return;
    setQuickSaving(true);
    try {
      const nextDueDate = quickDueDate || null;
      const nextDueTime = quickDueDate ? quickDueTime || null : null;
      const updates: Record<string, any> = {
        due_date: nextDueDate,
        due_time: nextDueTime,
      };
      await onTaskUpdate(task.id, updates as any);
      setQuickEditTaskId(null);
    } catch (error) {
      console.error("Error updating due date:", error);
    } finally {
      setQuickSaving(false);
    }
  };

  const getIndentLevel = (task: Task): number => {
    let level = 0;
    let currentTask = task;
    while (currentTask.parentId) {
      level++;
      currentTask = taskById.get(currentTask.parentId) || currentTask;
      if (currentTask.id === task.id) break; // Prevent infinite loop
    }
    return level;
  };

  const renderRichDescription = (text: string) => {
    // If the description contains HTML, render it directly.
    if (/<[a-z][\s\S]*>/i.test(text)) {
      return (
        <div
          className="prose prose-invert prose-sm max-w-none [&_img]:max-w-full [&_img]:rounded [&_a]:text-sky-400 [&_a]:underline"
          dangerouslySetInnerHTML={{ __html: text }}
        />
      );
    }
    // Plain text: linkify URLs, embed image URLs, show link preview cards.
    const parts = text.split(/(https?:\/\/[^\s]+)/g);
    return (
      <div className="space-y-2 whitespace-pre-wrap break-words">
        {parts.map((part, idx) => {
          if (!/^https?:\/\//.test(part)) {
            return <span key={idx}>{part}</span>;
          }
          const isImage = /\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i.test(part);
          if (isImage) {
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={idx}
                src={part}
                alt=""
                className="my-1 max-h-48 max-w-full rounded border border-zinc-700"
              />
            );
          }
          let host = part;
          try {
            host = new URL(part).hostname;
          } catch {}
          return (
            <a
              key={idx}
              href={part}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="my-1 flex items-center gap-2 rounded border border-zinc-700 bg-zinc-800/80 px-2 py-1.5 text-sky-400 hover:bg-zinc-700/80"
            >
              <img
                src={`https://www.google.com/s2/favicons?domain=${host}&sz=32`}
                alt=""
                className="h-4 w-4 rounded-sm"
              />
              <span className="truncate text-xs">{part}</span>
            </a>
          );
        })}
      </div>
    );
  };

  const renderTask = (task: Task) => {
    const indentLevel = getIndentLevel(task);
    const hasSubtasks = hasChildren(task.id);
    // Parent, child and standalone tasks each get their own glyph in the id
    // column so the hierarchy reads without relying on indentation alone.
    const TaskGlyph = hasSubtasks
      ? ListTree
      : indentLevel > 0
        ? CornerDownRight
        : Hash;
    const isCollapsed = collapsedTasks.has(task.id);
    const isLoading = loadingTaskIds?.has(task.id);
    const isAnimatingOut = animatingOutTaskIds?.has(task.id);
    const isOptimisticCompleted = optimisticCompletedIds?.has(task.id);
    const isDeleting = deletingTaskIds?.has(task.id);
    const isSaving = savingTaskIds?.has(task.id);
    const isRecentlySaved = recentlySavedTaskIds?.has(task.id);
    // Highlight rows that arrived/changed via a background refetch — but not
    // ones the user just saved themselves (those already get the green check).
    const isFreshlyUpdated =
      freshlyUpdatedTaskIds?.has(task.id) && !isRecentlySaved && !isSaving;
    const taskTagBadges = task.tagBadges?.length
      ? task.tagBadges
      : (task.tags || []).reduce<NonNullable<Task["tagBadges"]>>(
          (acc, tagId) => {
            const tag = tagsById.get(tagId);
            if (tag) {
              acc.push(tag);
            }
            return acc;
          },
          [],
        );
    const isCompleted = task.completed || isOptimisticCompleted;
    // Staging/production completion indicator. The per-project override wins
    // when set; otherwise fall back to the user's global setting.
    const envProjectId = (task as any).project_id || task.projectId;
    const envProject = projects?.find((p) => p.id === envProjectId);
    const projectEnvOverride =
      envProject?.showEnvIndicator ??
      (envProject as any)?.show_env_indicator ??
      null;
    const effectiveShowEnvIndicator =
      projectEnvOverride != null ? projectEnvOverride : showEnvIndicator;
    const completedEnv: "staging" | "production" | null =
      ((task as any).completed_env ?? task.completedEnv ?? null) || null;
    const dueDate = (task as any).due_date || task.dueDate;
    const dueDateOnly = dueDate
      ? dueDate.includes("T")
        ? dueDate.split("T")[0]
        : dueDate
      : null;
    const isDueToday = !!(dueDateOnly && isToday(dueDateOnly));
    const isBlocked = blockedTaskIds.has(task.id);
    const isLinkTarget =
      !!linkDrag && linkDrag.targetId === task.id && linkDrag.sourceId !== task.id;
    const isLinkSource = !!linkDrag && linkDrag.sourceId === task.id;
    const isLinkFlashing = linkFlashIds.has(task.id);
    const actionVisibilityClass = revealActionsOnHover
      ? "opacity-100 pointer-events-auto sm:opacity-0 sm:pointer-events-none sm:group-hover:opacity-100 sm:group-hover:pointer-events-auto sm:group-focus-within:opacity-100 sm:group-focus-within:pointer-events-auto"
      : "opacity-100 pointer-events-auto";

    // Pre-compute due date badge for flexible layout positioning
    const dueDateBadge = (() => {
      const dd = (task as any).due_date || task.dueDate;
      const dt = (task as any).due_time || task.dueTime;
      if (!dd) return null;
      const formatted = formatFullDueDate(dd, dt || undefined, true);
      // Overdue urgency stays visible via a red icon even when the date text
      // is hidden behind hover.
      const ddOnly = dd.includes("T") ? dd.split("T")[0] : dd;
      const isOverdueDate = !!getOverdueColor(ddOnly);
      const iconColorClass = isOverdueDate
        ? "text-red-400"
        : isToday(ddOnly)
          ? "text-orange-300"
          : "text-zinc-400";
      // Date text is hidden by default and revealed on badge hover as an
      // absolutely-positioned overlay so it never affects row layout.
      const revealText = (
        <span className="pointer-events-none absolute right-full top-1/2 z-10 mr-1.5 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-xs sm:text-[11px] text-zinc-200 shadow-lg group-hover/datebadge:block">
          {formatted}
        </span>
      );
      if (!enableDueDateQuickEdit || !onTaskUpdate) {
        return (
          <span
            className="group/datebadge relative flex items-center gap-1 text-xs sm:text-[11px] flex-shrink-0"
            title={formatted}
          >
            <Calendar className={`w-3.5 h-3.5 ${iconColorClass}`} />
            {revealText}
          </span>
        );
      }
      const isOpen = quickEditTaskId === task.id;
      return (
        <Popover.Root
          open={isOpen}
          onOpenChange={(open) => {
            if (open) {
              openQuickEditor(task);
            } else if (quickEditTaskId === task.id) {
              setQuickEditTaskId(null);
            }
          }}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              className="group/datebadge relative flex items-center gap-1 text-xs sm:text-[11px] flex-shrink-0"
              aria-label="Edit due date"
              title={formatted}
            >
              <Calendar className={`w-3.5 h-3.5 ${iconColorClass}`} />
              {revealText}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              side="bottom"
              align="start"
              sideOffset={8}
              className="z-50 w-64 max-w-[min(var(--radix-popper-available-width,100vw),calc(100vw-1rem))] rounded-lg bg-zinc-900 border border-zinc-800 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-300">
                    Due date
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickDueDate("");
                      setQuickDueTime("");
                    }}
                    className="text-xs text-zinc-500 hover:text-zinc-300"
                  >
                    Clear
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {quickDateOptions.map((option) => (
                    <button
                      key={option.label}
                      type="button"
                      onClick={() => setQuickDueDate(option.date)}
                      className={`px-2 py-1 rounded text-xs border transition-colors ${
                        quickDueDate === option.date
                          ? "bg-[rgb(var(--theme-primary-rgb))]/20 text-[rgb(var(--theme-primary-rgb))] border-[rgb(var(--theme-primary-rgb))]/40"
                          : "bg-zinc-800 text-zinc-300 border-zinc-700 hover:border-zinc-500"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs sm:text-[11px] text-zinc-500">
                    Date
                    <input
                      type="date"
                      value={quickDueDate}
                      onChange={(e) => setQuickDueDate(e.target.value)}
                      className="mt-1 w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-white themed-date-input"
                    />
                  </label>
                  <label className="text-xs sm:text-[11px] text-zinc-500">
                    Time
                    <input
                      type="time"
                      value={quickDueTime}
                      onChange={(e) => setQuickDueTime(e.target.value)}
                      className="mt-1 w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-white themed-date-input"
                    />
                  </label>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setQuickEditTaskId(null)}
                    className="text-xs text-zinc-500 hover:text-zinc-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickDueDate(task)}
                    disabled={quickSaving}
                    className="px-2 py-1 text-xs rounded bg-theme-gradient text-white hover:opacity-80 disabled:opacity-60"
                  >
                    {quickSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </div>
              <Popover.Arrow
                className="fill-zinc-900 stroke-zinc-800"
                width={10}
                height={6}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      );
    })();

    return (
      <div
        key={task.id}
        data-task-row="true"
        data-task-id={task.id}
        draggable={!isLoading && !isAnimatingOut && !linkDrag}
        onMouseDown={() => onTaskFocus?.(task.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ task, x: e.clientX, y: e.clientY });
        }}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("taskId", task.id);
        }}
        className={`task-list-row group relative z-0 hover:z-40 flex items-center gap-3 px-4 py-1 rounded-lg hover:bg-zinc-800/50 cursor-move ${
          isFreshlyUpdated ? "fresh-data-highlight" : ""
        } ${isLinkTarget ? "dependency-link-target" : ""} ${
          isLinkSource ? "dependency-link-source" : ""
        } ${isLinkFlashing ? "dependency-link-flash" : ""} ${isCompleted ? "opacity-50" : ""
        } ${isAnimatingOut ? "animate-slide-fade-out" : ""} ${isOptimisticCompleted && !isAnimatingOut ? "gradient-strikethrough gradient-strikethrough-complete" : ""} ${isLoading ? "opacity-70" : ""} ${
          isDeleting
            ? "gradient-strikethrough gradient-strikethrough-delete animate-breathe pointer-events-none"
            : ""
        } ${
          hasSubtasks && !isCollapsed
            ? "bg-violet-950/40 hover:bg-violet-950/50"
            : indentLevel > 0
              ? "bg-violet-900/10 hover:bg-violet-900/20"
              : ""
        }`}
        style={{ paddingLeft: `${6 + indentLevel * 16}px` }}
      >
        {/* Fixed-width expander slot (far left) — always reserved so parent and
            non-parent rows align identically with zero layout shift. -mr-2
            offsets the row gap so the chevron hugs the # column. */}
        <div className="-mr-2 flex w-4 flex-shrink-0 items-center justify-center">
          {hasSubtasks ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setCollapsedTasks((prev) => {
                  const next = new Set(prev);
                  if (next.has(task.id)) {
                    next.delete(task.id);
                  } else {
                    next.add(task.id);
                  }
                  return next;
                });
              }}
              className="relative group/expand text-zinc-400 hover:text-zinc-300 transition-colors"
              aria-label={isCollapsed ? "Show subtasks" : "Hide subtasks"}
            >
              {isCollapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
              <span className="absolute left-full ml-2 top-1/2 -translate-y-1/2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/expand:opacity-100 transition-opacity pointer-events-none z-50">
                {isCollapsed ? "Show subtasks" : "Hide subtasks"}
              </span>
            </button>
          ) : null}
        </div>

        <div className="relative flex flex-shrink-0 items-center justify-center">
          <span className="relative group/copyid flex items-center justify-center">
            <button
              type="button"
              onClick={(e) => copyTaskId(task.id, e)}
              className="text-zinc-600 hover:text-[rgb(var(--theme-primary-rgb))] transition-colors"
              aria-label="Copy task ID"
              title="Copy task ID"
            >
              <TaskGlyph className="w-4 h-4" />
            </button>
            <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/copyid:opacity-100 transition-opacity pointer-events-none z-50">
              Copy task ID
            </span>
          </span>
          {copiedTaskId === task.id && (
            <span className="absolute left-0 top-full mt-1 z-50 whitespace-nowrap text-xs sm:text-[10px] font-medium text-green-400 animate-fade-in-up">
              Copied!
            </span>
          )}
        </div>

        {bulkSelectMode &&
          onTaskSelect &&
          (isLoading ? (
            <Loader2 className="w-4 h-4 text-[rgb(var(--theme-primary-rgb))] animate-spin mr-1" />
          ) : (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onTaskSelect(task.id, e);
              }}
              className="text-zinc-400 hover:text-[rgb(var(--theme-primary-rgb))] transition-colors mr-1"
              disabled={isAnimatingOut}
            >
              {selectedTaskIds?.has(task.id) ? (
                <CheckSquare className="w-4 h-4 text-[rgb(var(--theme-primary-rgb))]" />
              ) : (
                <Square className="w-4 h-4" />
              )}
            </button>
          ))}

        <button
          onClick={() => {
            if (!isBlocked) {
              onTaskToggle(task.id);
            }
          }}
          className={`transition-colors flex-shrink-0 ${
            isDeleting
              ? "text-red-400"
              : isCompleted
                ? "text-green-500"
                : isBlocked
                  ? "text-zinc-500 cursor-not-allowed"
                  : isDueToday
                    ? "text-zinc-400"
                    : ""
          }`}
          style={
            !isCompleted && !isBlocked && !isDueToday
              ? { color: priorityColors[task.priority] }
              : undefined
          }
          disabled={isBlocked || isOptimisticCompleted}
          aria-label={isBlocked ? "Blocked — complete dependencies first" : "Complete task"}
          title={
            isBlocked
              ? "Complete dependencies first"
              : isCompleted
                ? "Reopen task"
                : "Complete task"
          }
        >
          {isCompleted ? (
            <CheckCircle2 className="w-5 h-5" />
          ) : isBlocked ? (
            <AlertCircle className="w-5 h-5" />
          ) : (
            <Circle className="w-5 h-5" />
          )}
        </button>

        {/* Staging/production completion indicator — a small colored dot that is
            hidden by default and revealed on row hover. Orange = completed on
            Staging (not yet in Production); green = completed on Production. */}
        {isCompleted && effectiveShowEnvIndicator && completedEnv ? (
          <span className="flex-shrink-0 opacity-0 transition-opacity group-hover:opacity-100">
            <Tooltip
              content={
                completedEnv === "production"
                  ? "Completed on Production"
                  : "Completed on Staging — not yet in Production"
              }
              side="top"
              className="flex items-center"
            >
              <span
                aria-hidden="true"
                className={`block h-2 w-2 rounded-full ${
                  completedEnv === "production"
                    ? "bg-green-500"
                    : "bg-orange-400"
                }`}
              />
            </Tooltip>
          </span>
        ) : null}

        {projects &&
          (() => {
            const projectId = (task as any).project_id || task.projectId;
            if (!projectId) return null;
            const project = projects.find((p) => p.id === projectId);
            if (!project) return null;
            // Clickable badge → type-to-search picker to move the task to
            // another project. Falls back to a static badge when no update
            // handler is wired for this list.
            return onTaskUpdate ? (
              <ProjectQuickPicker
                project={project}
                projects={projects}
                onSelect={(newProjectId) =>
                  onTaskUpdate(task.id, {
                    projectId: newProjectId,
                    project_id: newProjectId,
                  } as any)
                }
              />
            ) : (
              <span className="relative group/projectleft flex flex-shrink-0 items-center justify-center w-4">
                <span
                  className="w-4 h-4 rounded-full flex items-center justify-center text-[6px] font-bold text-white"
                  style={{ backgroundColor: project.color }}
                >
                  {getProjectAcronym(project.name)}
                </span>
                <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/projectleft:opacity-100 transition-opacity pointer-events-none z-50">
                  {project.name}
                </span>
              </span>
            );
          })()}

        <div
          className="flex-1 min-w-0 cursor-pointer"
          onClick={() => onTaskEdit(task)}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                {dueDateLayout === "inline" && dueDateBadge}
                <div className="flex flex-col gap-1 min-w-0 flex-1">
                  <div
                    className={`flex items-center gap-1.5 text-left text-sm leading-5 ${
                      isDeleting
                        ? "line-through text-red-400"
                        : isCompleted
                          ? "line-through text-green-500"
                          : isBlocked
                            ? "text-zinc-400"
                            : "text-white"
                    }`}
                  >
                    {(isLoading || isDeleting) && (
                      <Loader2
                        className={`h-3.5 w-3.5 flex-shrink-0 animate-spin ${
                          isDeleting ? "text-red-400" : "text-zinc-400"
                        }`}
                      />
                    )}
                    {isSaving && (
                      <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-[rgb(var(--theme-primary-rgb))]" />
                    )}
                    {!isSaving && isRecentlySaved && (
                      <CheckCircle2
                        className="h-3.5 w-3.5 flex-shrink-0 text-green-500 transition-opacity duration-1000 ease-out opacity-0"
                        style={{ animation: "task-save-check-fade 3s ease-out forwards" }}
                      />
                    )}
                    {task.description && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedDescriptions((prev) => {
                            const next = new Set(prev);
                            if (next.has(task.id)) {
                              next.delete(task.id);
                            } else {
                              next.add(task.id);
                            }
                            return next;
                          });
                        }}
                        className="flex flex-shrink-0 items-center text-zinc-500 hover:text-zinc-300 transition-colors"
                        aria-label={
                          showDescriptions || expandedDescriptions.has(task.id)
                            ? "Hide description"
                            : "Show description"
                        }
                        aria-expanded={
                          showDescriptions || expandedDescriptions.has(task.id)
                        }
                      >
                        <AlignLeft className="h-3 w-3" />
                      </button>
                    )}
                    <span className="min-w-0 flex-1 whitespace-normal break-words">
                      {isAiCreatedTask(task.id, aiCreatedByTaskId) ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const link = aiCreatedByTaskId?.[task.id];
                            if (link && onOpenAiRationale) {
                              onOpenAiRationale({
                                taskId: task.id,
                                taskName: task.name,
                                threadId: link.threadId,
                                rationale: link.rationale,
                              });
                            }
                          }}
                          aria-label="AI-created — view reasoning"
                          title="AI-created — view reasoning"
                          className="mr-1.5 inline-flex shrink-0 -translate-y-px items-center align-middle text-violet-400/90 hover:text-violet-300 transition-colors"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                      {/* Email affordance: EVERY email-derived task shows a
                          leading mail icon (regardless of whether it's also
                          AI-created). Clicking opens the full thread. */}
                      {emailThreadIdByTaskId?.[task.id] ? (
                        onOpenEmailThread ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenEmailThread(emailThreadIdByTaskId[task.id]);
                            }}
                            aria-label="View linked email"
                            title="View linked email"
                            className="mr-1.5 inline-flex shrink-0 -translate-y-px items-center align-middle text-sky-400/90 hover:text-sky-300 transition-colors"
                          >
                            <Mail className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <Mail
                            className="mr-1.5 inline-block h-3.5 w-3.5 shrink-0 -translate-y-px text-sky-400/80"
                            role="img"
                            aria-label="Created from email"
                          />
                        )
                      ) : null}
                      {(task as any).type === "bug" ||
                      (task as any).type === "feature" ? (
                        <span
                          className={`mr-1.5 inline-block rounded px-1 py-0.5 align-middle text-[10px] font-semibold uppercase leading-none ${
                            (task as any).type === "bug"
                              ? "bg-red-500/20 text-red-400"
                              : "bg-emerald-500/20 text-emerald-400"
                          }`}
                        >
                          {(task as any).type}
                        </span>
                      ) : null}
                      {/* A supply is identified by its make/model or type, not
                          by a free-text title, so the identity is the primary
                          label. Falls back to the stored name for supplies
                          predating the identity fields. */}
                      {isSupply(task as any) ? (
                        <>
                          <ShoppingCart
                            className="mr-1.5 inline-block h-3.5 w-3.5 shrink-0 -translate-y-px text-amber-300"
                            role="img"
                            aria-label="Supply"
                          />
                          {taskDisplayName(task as any, task.name)}
                        </>
                      ) : (
                        task.name
                      )}
                      {emailSenderByTaskId?.[task.id] ? (
                        <span
                          className="ml-2 font-normal opacity-50"
                          title={`From: ${emailSenderByTaskId[task.id]}`}
                        >
                          From: {emailSenderByTaskId[task.id]}
                        </span>
                      ) : task.agentName ? (
                        <span
                          className="ml-2 font-normal opacity-50"
                          title={
                            task.agentModel
                              ? `${task.agentName} · ${task.agentModel}`
                              : task.agentName
                          }
                        >
                          {task.agentName}
                          {task.agentModel ? ` · ${task.agentModel}` : ""}
                        </span>
                      ) : null}
                    </span>
                    {dominoByTaskId?.[task.id] ? (
                      <DominoBadge
                        domino={dominoByTaskId[task.id]}
                        rationale={dominoRationaleByTaskId?.[task.id]}
                        className="shrink-0"
                      />
                    ) : null}
                  </div>
                  {task.description &&
                    (() => {
                      const isDescOpen =
                        showDescriptions ||
                        expandedDescriptions.has(task.id);
                      return (
                        <div className="flex flex-col">
                          {/* Animated slide-down reveal via grid-rows transition */}
                          <div
                            className={`grid transition-all duration-200 ease-out ${
                              isDescOpen
                                ? "grid-rows-[1fr] opacity-100 mt-1"
                                : "grid-rows-[0fr] opacity-0"
                            }`}
                          >
                            <div className="overflow-hidden">
                              <div className="text-xs text-zinc-400 text-left">
                                {renderRichDescription(task.description)}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  {dueDateLayout === "below" && dueDateBadge && (
                    <div className="mt-1">{dueDateBadge}</div>
                  )}
                </div>
                {isBlocked && !isCompleted && (
                  <div className="relative group/blocked flex items-center gap-1 text-[rgb(var(--theme-primary-rgb))] flex-shrink-0 cursor-help">
                    <Link2 className="w-3 h-3" />
                    <span className="text-xs">Blocked</span>
                    <span className="absolute right-0 bottom-full mb-1 px-2 py-1.5 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/blocked:opacity-100 transition-opacity pointer-events-none z-50">
                      <span className="block font-semibold text-zinc-300">
                        Blocked by:
                      </span>
                      {(allTasks
                        ? getBlockingTasks(task, allTasks)
                        : []
                      ).map((blocker) => (
                        <span key={blocker.id} className="block">
                          • {blocker.name}
                        </span>
                      ))}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="relative flex items-center text-xs flex-shrink-0">
              {/* Hover actions are absolutely positioned so they reserve no row
                  width when hidden — prevents premature title wrapping. */}
              {/* Toolbar floats left of the metadata column. It lives inside the
                  row's `group` so group-hover/focus-within keep it shown. We use
                  right-edge PADDING (pr-3) instead of a margin so the hit area is
                  continuous — the cursor never crosses an unhittable gap on its
                  way to the buttons (which previously dropped the hover state). */}
              <div
                className={`absolute right-full top-1/2 z-30 flex -translate-y-1/2 items-center gap-3 rounded-md bg-zinc-800/95 py-1 pl-2 pr-3 shadow-lg transition-opacity duration-200 ${actionVisibilityClass}`}
              >
                {((task as any).due_date || task.dueDate) && onTaskUpdate ? (
                  <span className="relative group/removedate flex items-center justify-center w-4">
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        await onTaskUpdate(task.id, {
                          due_date: null,
                          due_time: null,
                        } as any);
                      }}
                      className="text-zinc-600 hover:text-orange-400 transition-colors"
                      aria-label="Remove due date"
                    >
                      <CalendarX2 className="w-4 h-4" />
                    </button>
                    <span className="absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/removedate:opacity-100 transition-opacity pointer-events-none z-50">
                      Remove due date
                    </span>
                  </span>
                ) : null}

                {onLinkDependency ? (
                  <span className="relative group/linkdep flex items-center justify-center w-4">
                    <button
                      type="button"
                      draggable={false}
                      onPointerDown={(e) => startLinkDrag(task.id, e)}
                      onClick={(e) => e.stopPropagation()}
                      className="cursor-grab touch-none text-zinc-600 hover:text-[rgb(var(--theme-primary-rgb))] transition-colors active:cursor-grabbing"
                      aria-label="Drag to link a dependency"
                      title="Drag onto another task to make this task depend on it"
                    >
                      <Spline className="w-4 h-4" />
                    </button>
                    <span className="absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/linkdep:opacity-100 transition-opacity pointer-events-none z-50">
                      Drag to link
                    </span>
                  </span>
                ) : null}

                {onAddDependency ? (
                  <span className="relative group/adddep flex items-center justify-center w-4">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddDependency(task);
                      }}
                      className="text-zinc-600 hover:text-[rgb(var(--theme-primary-rgb))] transition-colors"
                      aria-label="Add dependency"
                    >
                      <Link2 className="w-4 h-4" />
                    </button>
                    <span className="absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/adddep:opacity-100 transition-opacity pointer-events-none z-50">
                      Add dependency
                    </span>
                  </span>
                ) : null}

                <span className="relative group/editbtn flex items-center justify-center w-4">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onTaskEdit(task);
                    }}
                    className="text-zinc-600 hover:text-zinc-400 transition-colors"
                    aria-label="Edit task"
                  >
                    <Edit className="w-4 h-4" />
                  </button>
                  <span className="absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/editbtn:opacity-100 transition-opacity pointer-events-none z-50">
                    Edit task
                  </span>
                </span>

                <span className="relative group/deletebtn flex items-center justify-center w-4">
                  {isDeleting ? (
                    <Loader2 className="w-4 h-4 animate-spin text-red-400" />
                  ) : (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onTaskDelete(task.id);
                      }}
                      className="text-zinc-600 hover:text-red-400 transition-colors"
                      aria-label="Delete task"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                  <span className="absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/deletebtn:opacity-100 transition-opacity pointer-events-none z-50">
                    Delete task (moves to Trash)
                  </span>
                </span>
              </div>

              <div className="flex items-center gap-2">
                {/* Integration provenance (e.g. Swarm Tester) — right end of the
                    row, before the other trailing metadata/action icons. */}
                <TaskSourceIcon source={task.source} sourceUrl={task.sourceUrl} />
<UnauthenticatedBadge task={task} />

                {(task as any).devnotesMeta || (task as any).devnotes_meta ? (
                  <span className="relative group/devnotes flex items-center justify-center w-4">
                    <StickyNote className="w-4 h-4 text-amber-400" />
                    <span className="absolute right-full mr-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/devnotes:opacity-100 transition-opacity pointer-events-none z-50">
                      Has DevNotes
                    </span>
                  </span>
                ) : null}

                {/* The clickable email affordance now lives on the LEADING mail
                    icon next to the task name (see above), so the trailing
                    duplicate was removed to avoid two identical email icons. */}
                {task.todoistId ? (
                  <span
                    className={`relative group/todoist flex items-center justify-center w-4 transition-opacity ${actionVisibilityClass}`}
                  >
                    <span className="text-xs sm:text-[10px] text-zinc-500 font-bold">
                      T
                    </span>
                    <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/todoist:opacity-100 transition-opacity pointer-events-none z-50">
                      Synced from Todoist
                    </span>
                  </span>
                ) : null}

                {/* Recurring - first position */}
                {task.recurringPattern ? (
                  <span className="relative group/recurring flex items-center justify-center w-4">
                    <Repeat2 className="w-4 h-4 text-purple-400" />
                    <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/recurring:opacity-100 transition-opacity pointer-events-none z-50">
                      {getRecurringTooltip(task.recurringPattern)}
                    </span>
                  </span>
                ) : null}

                {task.assignedToName ? (
                  <span className="relative group/assignee flex items-center justify-center w-6">
                    <UserAvatar
                      name={(task as any).assignedToName}
                      profileColor={(task as any).assignedToColor}
                      memoji={(task as any).assignedToMemoji}
                      size={24}
                      className="text-xs font-medium"
                    />
                    <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/assignee:opacity-100 transition-opacity pointer-events-none z-50">
                      {task.assignedToName}
                    </span>
                  </span>
                ) : null}

                {task.deadline ? (
                  <span className="relative group/deadline flex items-center justify-center w-4 text-red-400">
                    <Flag className="w-4 h-4" />
                    <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/deadline:opacity-100 transition-opacity pointer-events-none z-50">
                      Deadline: {formatFullDueDate(task.deadline)}
                    </span>
                  </span>
                ) : null}

                {/* Time Estimate */}
                {(() => {
                  const te =
                    (task as any).time_estimate ?? (task as any).timeEstimate;
                  if (!te) return null;
                  const mins = Number(te);
                  const h = Math.floor(mins / 60);
                  const m = mins % 60;
                  const label =
                    h > 0 && m > 0 ? `${h}h ${m}m` : h > 0 ? `${h}h` : `${m}m`;
                  return (
                    <span
                      className="relative group/estimate flex items-center justify-center gap-0.5"
                      title={`Estimated: ${label}`}
                    >
                      <Clock className="w-3.5 h-3.5 text-teal-400" />
                      <span className="text-xs sm:text-[10px] text-teal-400 font-medium">
                        {label}
                      </span>
                      <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/estimate:opacity-100 transition-opacity pointer-events-none z-50">
                        Estimated: {label}
                      </span>
                    </span>
                  );
                })()}

                {/* Parent task: running time + cost subtotal of its subtree,
                    so a collapsed parent still shows what it rolls up to. */}
                {hasSubtasks && (
                  <RollupSubtotal
                    items={descendantsOf(task.id) as any}
                    className="rounded bg-zinc-800/60 px-1.5 py-0.5"
                  />
                )}

                {/* Supply line item: quantity x price, vendor, line total */}
                {isSupply(task as any) && (
                  <span
                    className="flex items-center gap-1 text-xs sm:text-[10px] text-amber-300"
                    title={[
                      supplyVendor(task as any)
                        ? `Vendor: ${supplyVendor(task as any)}`
                        : null,
                      supplyLineTotal(task as any) !== null
                        ? `Line total: ${formatCurrency(supplyLineTotal(task as any))}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    {/* The identity now leads the row's primary label, so this
                        badge carries only the amounts and the vendor. */}
                    {supplyPrice(task as any) !== null && (
                      <span className="font-medium">
                        {formatQuantity(supplyQuantity(task as any) ?? 1)} ×{" "}
                        {formatCurrency(supplyPrice(task as any))}
                        {" = "}
                        {formatCurrency(supplyLineTotal(task as any))}
                      </span>
                    )}
                    {(() => {
                      // A vendor may be a plain name or a URL. URLs render as a
                      // link labelled by site name with an open-in-new-tab
                      // affordance; plain names stay text.
                      const vendor = parseSupplyVendor(task as any);
                      if (!vendor) return null;
                      if (!vendor.url) {
                        return (
                          <span className="text-amber-300/70">
                            @ {vendor.label}
                          </span>
                        );
                      }
                      return (
                        <a
                          href={vendor.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title={`Open ${vendor.label} in a new tab`}
                          className="inline-flex items-center gap-0.5 text-amber-300/70 underline-offset-2 hover:text-amber-200 hover:underline"
                        >
                          @ {vendor.label}
                          <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                        </a>
                      );
                    })()}
                  </span>
                )}

                {/* Comments indicator */}
                {(task as any).todoistCommentCount > 0 ||
                (task as any).commentCount > 0 ? (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onTaskEdit(task);
                    }}
                    className="relative group/comments flex items-center justify-center w-4"
                  >
                    <MessageCircle className="w-4 h-4 text-blue-400" />
                    <span className="absolute -top-1 -right-1 min-w-[12px] h-3 bg-blue-500 text-white text-[8px] font-bold rounded-full flex items-center justify-center px-0.5">
                      {(task as any).todoistCommentCount ||
                        (task as any).commentCount}
                    </span>
                    <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/comments:opacity-100 transition-opacity pointer-events-none z-50">
                      {(task as any).todoistCommentCount ||
                        (task as any).commentCount}{" "}
                      comment
                      {((task as any).todoistCommentCount ||
                        (task as any).commentCount) !== 1
                        ? "s"
                        : ""}
                    </span>
                  </button>
                ) : null}

                {!isCompleted ? (
                  <span className="relative group/priority flex items-center justify-center w-4">
                    <Flag
                      className="w-4 h-4"
                      style={{
                        color: STANDARD_PRIORITY_FLAG_COLORS[task.priority],
                      }}
                    />
                    <span className="absolute left-full ml-2 px-2 py-1 text-xs text-white bg-black rounded shadow-lg whitespace-nowrap opacity-0 group-hover/priority:opacity-100 transition-opacity pointer-events-none z-50">
                      Priority {task.priority}
                    </span>
                  </span>
                ) : null}

                {((task as any).requires_hitl ?? task.requiresHitl) ? (
                  <span
                    className="inline-flex items-center gap-1 flex-shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs sm:text-[10px] font-medium uppercase tracking-[0.12em] text-amber-300"
                    title="Requires Human in the Loop (HITL) to complete — AI agents won't auto-complete this task"
                  >
                    <UserCheck className="h-3 w-3" />
                    HITL
                  </span>
                ) : null}

                {((task as any).llm_model ?? task.llmModel) ||
                ((task as any).llm_effort ?? task.llmEffort) ? (
                  <span
                    className="inline-flex items-center gap-1 flex-shrink-0 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-xs sm:text-[10px] font-medium text-sky-300"
                    title={`LLM: ${[
                      (task as any).llm_provider ?? task.llmProvider,
                      (task as any).llm_model ?? task.llmModel,
                      (task as any).llm_effort ?? task.llmEffort,
                    ]
                      .filter(Boolean)
                      .join(" · ")}`}
                  >
                    <Cpu className="h-3 w-3" />
                    {(task as any).llm_model ?? task.llmModel ?? "LLM"}
                    {((task as any).llm_effort ?? task.llmEffort)
                      ? ` · ${(task as any).llm_effort ?? task.llmEffort}`
                      : ""}
                  </span>
                ) : null}

                {taskTagBadges.length > 0 ? (
                  <div className="flex items-center gap-1.5 max-w-[220px] overflow-hidden">
                    {taskTagBadges.slice(0, 3).map((tag) =>
                      tag.name.toLowerCase() === "devnotes" ? (
                        // DevNotes renders as an icon-only badge instead of a text chip
                        <span
                          key={tag.id}
                          className="inline-flex items-center rounded-full border p-1"
                          style={{
                            color: tag.color,
                            borderColor: `${tag.color}66`,
                            backgroundColor: `${tag.color}1a`,
                          }}
                          title="DevNotes"
                        >
                          <StickyNote className="h-3 w-3" />
                        </span>
                      ) : (
                        <span
                          key={tag.id}
                          className="inline-flex max-w-[88px] items-center rounded-full border px-2 py-0.5 text-xs sm:text-[10px] font-medium uppercase tracking-[0.12em] truncate"
                          style={{
                            color: tag.color,
                            borderColor: `${tag.color}66`,
                            backgroundColor: `${tag.color}1a`,
                          }}
                          title={tag.name}
                        >
                          {tag.name}
                        </span>
                      ),
                    )}
                    {taskTagBadges.length > 3 ? (
                      <span
                        className="text-xs sm:text-[10px] text-zinc-500"
                        title={taskTagBadges
                          .slice(3)
                          .map((tag) => tag.name)
                          .join(", ")}
                      >
                        +{taskTagBadges.length - 3}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {dueDateLayout === "right" && dueDateBadge}
              </div>


            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="py-1">
      <DependencyLinkOverlay drag={linkDrag} />
      {sortedActiveTasks.map(renderTask)}

      {sortedActiveTasks.length === 0 && completedTasks.length === 0 && (
        <div className="text-center py-12 text-zinc-500">
          <p>No tasks to display</p>
        </div>
      )}

      {completedTasks.length > 0 && (
        <div className="mt-8 border-t border-zinc-800 pt-4">
          <button
            onClick={() => setShowCompletedTasks(!showCompletedTasks)}
            className="flex items-center gap-2 px-4 py-2 text-sm text-zinc-400 hover:text-zinc-300 transition-colors"
          >
            {showCompletedTasks ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
            Completed ({completedTasks.length})
          </button>

          {showCompletedTasks && (
            <div className="mt-2">{sortedCompletedTasks.map(renderTask)}</div>
          )}
        </div>
      )}

      {contextMenu ? (
        <TaskContextMenu
          task={contextMenu.task}
          x={contextMenu.x}
          y={contextMenu.y}
          projects={projects}
          members={members}
          currentUserId={currentUserId}
          onClose={() => setContextMenu(null)}
          onToggle={onTaskToggle}
          onEdit={onTaskEdit}
          onUpdate={onTaskUpdate}
          onAddDependency={onAddDependency}
          onDelete={onTaskDelete}
        />
      ) : null}
    </div>
  );
}
