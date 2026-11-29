"use client";

import { useState, useEffect, useMemo } from "react";
import {
  ChevronRight,
  ChevronDown,
  Edit,
  Trash2,
  Plus,
  ListPlus,
  GripVertical,
  Target,
  Boxes,
  FileText,
  X,
} from "lucide-react";
import { Section, Task, Database, Goal } from "@/lib/types";
import { getSectionIcon } from "@/lib/section-icons";
import { Tooltip } from "@/components/tooltip";
import { PlanPanel } from "./plan-panel";
import { TaskList } from "./task-list";
import { SupplyTotal } from "./supply-total";
import { RollupSubtotal } from "./rollup-subtotal";
import { OnHandSuppliesCard } from "./on-hand-supplies-card";
import type { SupplyLike } from "@/lib/supply";
import { GoalGroupShell } from "./goal-group";
import { GoalEdits } from "./edit-goal-modal";

interface SectionViewProps {
  section: Section;
  tasks: Task[];
  allTasks: Task[];
  database: Database;
  level?: number;
  priorityColor?: string;
  currentUserId?: string;
  completedAccordionKey?: string;
  revealActionsOnHover?: boolean;
  scheduledFirst?: boolean;
  dueDateLayout?: "inline" | "below" | "right";
  bulkSelectMode?: boolean;
  selectedTaskIds?: Set<string>;
  loadingTaskIds?: Set<string>;
  animatingOutTaskIds?: Set<string>;
  optimisticCompletedIds?: Set<string>;
  sectionTasksBySectionId?: Map<string, Task[]>;
  childSectionsByParentId?: Map<string, Section[]>;
  goalsBySectionId?: Map<string | null, Goal[]>;
  /** Sections with an in-flight save; they breathe until it settles. */
  savingSectionIds?: Set<string>;
  enableDueDateQuickEdit?: boolean;
  onTaskFocus?: (taskId: string) => void;
  onTaskUpdate?: (
    taskId: string,
    updates: Partial<Task>,
  ) => Promise<void> | void;
  onLinkDependency?: (sourceId: string, targetId: string) => Promise<boolean>;
  onTaskToggle: (taskId: string) => void;
  onTaskEdit: (task: Task) => void;
  onTaskDelete: (taskId: string) => void;
  onTaskSelect?: (taskId: string, event?: React.MouseEvent) => void;
  onSectionEdit: (section: Section) => void;
  onSectionDelete: (sectionId: string) => void;
  onAddTask: (section: Section) => void;
  onAddSection: (parentId: string) => void;
  onAddSectionAfter?: (section: Section) => void;
  onTaskDrop: (taskId: string, sectionId: string) => void;
  onSectionReorder: (sectionId: string, newOrder: number) => void;
  onAddGoal?: (projectId: string, sectionId?: string) => void;
  onCompleteGoal?: (goalId: string, completed: boolean) => void;
  onRenameGoal?: (goalId: string, name: string) => void;
  onUpdateGoal?: (goalId: string, edits: GoalEdits) => void;
  onDeleteGoal?: (goalId: string) => void;
  onTaskDropToGoal?: (
    taskId: string,
    goalId: string,
    sectionId?: string,
  ) => void;
  onSectionDropToGoal?: (sectionId: string, goalId: string) => void;
  onSectionDropToSection?: (sectionId: string, targetSectionId: string) => void;
  onAddTaskToGoal?: (goalId: string) => void;
  onAddSectionToGoal?: (goalId: string) => void;
  onAddSubGoal?: (goalId: string) => void;
  userId: string;
}

export function SectionView({
  section,
  tasks,
  allTasks,
  database,
  level = 0,
  priorityColor,
  currentUserId,
  completedAccordionKey,
  revealActionsOnHover = false,
  scheduledFirst = false,
  dueDateLayout = "inline",
  bulkSelectMode = false,
  selectedTaskIds,
  loadingTaskIds,
  animatingOutTaskIds,
  optimisticCompletedIds,
  sectionTasksBySectionId,
  childSectionsByParentId,
  goalsBySectionId,
  savingSectionIds,
  enableDueDateQuickEdit = false,
  onTaskFocus,
  onTaskUpdate,
  onLinkDependency,
  onTaskToggle,
  onTaskEdit,
  onTaskDelete,
  onTaskSelect,
  onSectionEdit,
  onSectionDelete,
  onAddTask,
  onAddSection,
  onAddSectionAfter,
  onTaskDrop,
  onSectionReorder,
  onAddGoal,
  onCompleteGoal,
  onRenameGoal,
  onUpdateGoal,
  onDeleteGoal,
  onTaskDropToGoal,
  onSectionDropToGoal,
  onSectionDropToSection,
  onAddTaskToGoal,
  onAddSectionToGoal,
  onAddSubGoal,
  userId,
}: SectionViewProps) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [showSupplies, setShowSupplies] = useState(false);
  const [showPlans, setShowPlans] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [isDraggingSelf, setIsDraggingSelf] = useState(false);

  // Load collapsed state from user preferences
  useEffect(() => {
    const preference = database.userSectionPreferences?.find(
      (pref) => pref.userId === userId && pref.sectionId === section.id,
    );
    if (preference) {
      setIsCollapsed(preference.isCollapsed);
    }
  }, [database.userSectionPreferences, userId, section.id]);

  const SectionIcon = getSectionIcon(section.icon);

  // Get tasks for this section
  const sectionTasks = useMemo(() => {
    const indexedTasks = sectionTasksBySectionId?.get(section.id);
    if (indexedTasks) return indexedTasks;

    return tasks.filter((task) => {
      const taskSections =
        database.taskSections?.filter((ts) => ts.taskId === task.id) || [];
      return (
        taskSections.some((ts) => ts.sectionId === section.id) ||
        task.sectionId === section.id ||
        (task as any).section_id === section.id
      );
    });
  }, [database.taskSections, section.id, sectionTasksBySectionId, tasks]);

  // Get child sections
  const childSections = useMemo(() => {
    const indexedChildren = childSectionsByParentId?.get(section.id);
    if (indexedChildren) return indexedChildren;

    return (
      database.sections
        ?.filter((s) => s.parentId === section.id)
        .sort((a, b) => (a.order || 0) - (b.order || 0)) || []
    );
  }, [childSectionsByParentId, database.sections, section.id]);

  // Goals attached to this section (null-section goals are handled by the
  // caller in the unsectioned area).
  const goalsForSection = useMemo(
    () =>
      (goalsBySectionId?.get(section.id) || []).filter(
        // Sub-goals render nested inside their parent goal, not here.
        (g) => !(g.parentGoalId || (g as any).parent_goal_id),
      ),
    [goalsBySectionId, section.id],
  );

  const getTaskGoalId = (task: Task): string | null =>
    (task.goalId || (task as any).goal_id || null) as string | null;

  const getTaskParentId = (task: Task): string | null =>
    (task.parentId || (task as any).parent_id || null) as string | null;

  // Grouping is decided by ROOT tasks; every descendant travels with its
  // parent. A subtask carries its own goal_id (often none, e.g. a supply added
  // under a goal-assigned parent), so grouping each task by its own goal split
  // children away from their parents into a different list, where they
  // rendered as detached top-level rows.
  const sectionTaskIds = useMemo(
    () => new Set(sectionTasks.map((t) => t.id)),
    [sectionTasks],
  );

  const childrenByParent = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of sectionTasks) {
      const parentId = getTaskParentId(task);
      if (!parentId || !sectionTaskIds.has(parentId)) continue;
      const siblings = map.get(parentId);
      if (siblings) siblings.push(task);
      else map.set(parentId, [task]);
    }
    return map;
  }, [sectionTasks, sectionTaskIds]);

  /** A task whose parent is outside this section renders as a root here. */
  const isRootInSection = (task: Task) => {
    const parentId = getTaskParentId(task);
    return !parentId || !sectionTaskIds.has(parentId);
  };

  const withDescendants = (roots: Task[]): Task[] => {
    const out: Task[] = [];
    const walk = (task: Task) => {
      out.push(task);
      for (const child of childrenByParent.get(task.id) || []) walk(child);
    };
    roots.forEach(walk);
    return out;
  };

  // When goals exist, split them out of the flat list; otherwise every task
  // renders in the single ungrouped list (unchanged behavior).
  const goalLessTasks = useMemo(
    () =>
      goalsForSection.length > 0
        ? withDescendants(
            sectionTasks.filter(
              (task) => isRootInSection(task) && !getTaskGoalId(task),
            ),
          )
        : sectionTasks,
    [goalsForSection.length, sectionTasks],
  );

  const renderTaskList = (listTasks: Task[], keySuffix: string) => (
    <TaskList
      tasks={listTasks}
      allTasks={allTasks}
      projects={database.projects}
      tags={database.tags}
      currentUserId={currentUserId}
      priorityColor={priorityColor}
      showEnvIndicator={
        (() => {
          const u = database.users?.find((x) => x.id === currentUserId);
          const v =
            (u as any)?.showEnvIndicator ?? (u as any)?.show_env_indicator;
          return v !== false;
        })()
      }
      showCompleted={database.settings?.showCompletedTasks ?? true}
      scheduledFirst={scheduledFirst}
      completedAccordionKey={
        completedAccordionKey
          ? `${completedAccordionKey}-section-${section.id}-${keySuffix}`
          : undefined
      }
      revealActionsOnHover={revealActionsOnHover}
      dueDateLayout={dueDateLayout}
      uniformDueBadgeWidth={dueDateLayout === "inline"}
      bulkSelectMode={bulkSelectMode}
      selectedTaskIds={selectedTaskIds}
      loadingTaskIds={loadingTaskIds}
      animatingOutTaskIds={animatingOutTaskIds}
      optimisticCompletedIds={optimisticCompletedIds}
      enableDueDateQuickEdit={enableDueDateQuickEdit}
      onTaskFocus={onTaskFocus}
      onTaskUpdate={onTaskUpdate}
      onLinkDependency={onLinkDependency}
      onTaskToggle={onTaskToggle}
      onTaskEdit={onTaskEdit}
      onTaskDelete={onTaskDelete}
      onTaskSelect={onTaskSelect}
    />
  );

  // Recursively render a goal and everything nested inside it: its tasks, its
  // owned task lists (sections with goal_id), and its sub-goals.
  const renderGoalNode = (goal: Goal): React.ReactNode => {
    const goalTasks = withDescendants(
      sectionTasks.filter(
        (task) => isRootInSection(task) && getTaskGoalId(task) === goal.id,
      ),
    );
    const completedCount = goalTasks.filter(
      (task) => task.completed || optimisticCompletedIds?.has(task.id),
    ).length;
    const goalOwnedSections = (database.sections || []).filter(
      (s) =>
        (s.goalId || (s as any).goal_id) === goal.id &&
        !(s as any).is_deleted &&
        !(s as any).isDeleted,
    );
    const subGoals = (database.goals || []).filter(
      (g) =>
        (g.parentGoalId || (g as any).parent_goal_id) === goal.id &&
        !(g as any).deleted_at,
    );
    const hasContent =
      goalTasks.length > 0 ||
      goalOwnedSections.length > 0 ||
      subGoals.length > 0;

    return (
      <div key={goal.id} className="mb-1.5">
        <GoalGroupShell
          goal={goal}
          completedCount={completedCount}
          totalCount={goalTasks.length}
          sectionId={section.id}
          onTaskDropToGoal={onTaskDropToGoal}
          onSectionDropToGoal={onSectionDropToGoal}
          onCompleteGoal={onCompleteGoal}
          onRenameGoal={onRenameGoal}
          onUpdateGoal={onUpdateGoal}
          onDeleteGoal={onDeleteGoal}
          onAddTaskToGoal={onAddTaskToGoal}
          onAddSectionToGoal={onAddSectionToGoal}
          onAddSubGoal={onAddSubGoal}
        >
          {goalTasks.length > 0 && renderTaskList(goalTasks, `goal-${goal.id}`)}
          {goalOwnedSections.map((ownedSection) => (
            <SectionView
              key={ownedSection.id}
              section={ownedSection}
              tasks={tasks}
              allTasks={allTasks}
              database={database}
              level={level + 1}
              priorityColor={priorityColor}
              currentUserId={currentUserId}
              completedAccordionKey={completedAccordionKey}
              revealActionsOnHover={revealActionsOnHover}
              scheduledFirst={scheduledFirst}
              dueDateLayout={dueDateLayout}
              bulkSelectMode={bulkSelectMode}
              selectedTaskIds={selectedTaskIds}
              loadingTaskIds={loadingTaskIds}
              animatingOutTaskIds={animatingOutTaskIds}
              optimisticCompletedIds={optimisticCompletedIds}
              sectionTasksBySectionId={sectionTasksBySectionId}
              childSectionsByParentId={childSectionsByParentId}
              goalsBySectionId={goalsBySectionId}
              savingSectionIds={savingSectionIds}
              enableDueDateQuickEdit={enableDueDateQuickEdit}
              onTaskFocus={onTaskFocus}
              onTaskUpdate={onTaskUpdate}
              onLinkDependency={onLinkDependency}
              onTaskToggle={onTaskToggle}
              onTaskEdit={onTaskEdit}
              onTaskDelete={onTaskDelete}
              onTaskSelect={onTaskSelect}
              onSectionEdit={onSectionEdit}
              onSectionDelete={onSectionDelete}
              onAddTask={onAddTask}
              onAddSection={onAddSection}
              onAddSectionAfter={onAddSectionAfter}
              onTaskDrop={onTaskDrop}
              onSectionReorder={onSectionReorder}
              onAddGoal={onAddGoal}
              onCompleteGoal={onCompleteGoal}
              onRenameGoal={onRenameGoal}
              onUpdateGoal={onUpdateGoal}
              onDeleteGoal={onDeleteGoal}
              onTaskDropToGoal={onTaskDropToGoal}
              onSectionDropToGoal={onSectionDropToGoal}
              onSectionDropToSection={onSectionDropToSection}
              onAddTaskToGoal={onAddTaskToGoal}
              onAddSectionToGoal={onAddSectionToGoal}
              onAddSubGoal={onAddSubGoal}
              userId={userId}
            />
          ))}
          {subGoals.map((subGoal) => renderGoalNode(subGoal))}
        </GoalGroupShell>
      </div>
    );
  };

  const handleToggleCollapse = async () => {
    const newCollapsed = !isCollapsed;
    setIsCollapsed(newCollapsed);

    // Save preference
    try {
      await fetch("/api/user-section-preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          sectionId: section.id,
          isCollapsed: newCollapsed,
        }),
      });
    } catch (error) {
      console.error("Failed to save section preference:", error);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);

    const draggedSectionId = e.dataTransfer.getData("sectionId");
    if (draggedSectionId && draggedSectionId !== section.id) {
      onSectionDropToSection?.(draggedSectionId, section.id);
      return;
    }

    const taskId = e.dataTransfer.getData("taskId");
    if (taskId) {
      onTaskDrop(taskId, section.id);
    }
  };

  return (
    <div
      className={`${level > 0 ? "ml-4" : "section-visibility-auto"} group/section`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Section Header */}
      <div
        draggable
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("sectionId", section.id);
          // Ghost = the section header itself (natural drag preview).
          const header = e.currentTarget as HTMLElement;
          e.dataTransfer.setDragImage(header, 16, 16);
          setIsDraggingSelf(true);
        }}
        onDragEnd={() => setIsDraggingSelf(false)}
        className={`flex items-center gap-1 px-2 py-0.5 rounded-lg hover:bg-zinc-800/50 group transition-all cursor-pointer ${
          isDraggingSelf ? "opacity-50" : ""
        } ${
          dragOver ? "bg-zinc-800/50 ring-2 ring-[var(--theme-primary)]" : ""
        }`}
        onClick={handleToggleCollapse}
      >
        <button className="p-0.5">
          {isCollapsed ? (
            <ChevronRight className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {/* Icon and color dot are omitted entirely when unset — rendering them
            empty left their surrounding gaps behind as dead space. */}
        <div className="flex items-center gap-2 flex-1">
          <SectionIcon
            className="w-4 h-4 shrink-0"
            style={{ color: section.color }}
          />
          {/* The dot is omitted when no color is set: an empty one left its
              surrounding gaps behind as dead space next to the chevron. */}
          {section.color && (
            <div
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: section.color }}
            />
          )}
          {/* text-sm matches the goal name (goal-group.tsx) and the task name
              (task-list.tsx); without it this inherited text-base and rendered
              a step larger than everything it sits above. */}
          <span className="text-sm font-medium text-white">{section.name}</span>
          <span className="text-xs text-zinc-500">({sectionTasks.length})</span>
          {/* Supplies subtotal for this section, in the heading rather than on
              a row of its own. Covers every task filed under it, including
              those grouped into goals; child sections carry their own. */}
          <SupplyTotal
            items={sectionTasks as SupplyLike[]}
            variant="inline"
          />
          {/* Running time subtotal for the list. Cost is already shown by
              <SupplyTotal> above, so this contributes time only. */}
          <RollupSubtotal
            items={sectionTasks as any}
            showCost={false}
          />
        </div>

        <div className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 flex items-center gap-1 transition-opacity">
          <Tooltip content="Add task" side="top" className="inline-flex">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onAddTask(section);
              }}
              className="p-1 hover:bg-zinc-700 rounded transition-colors"
            >
              <Plus className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip content="Supplies on hand" side="top" className="inline-flex">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowSupplies((v) => !v);
                if (isCollapsed) setIsCollapsed(false);
              }}
              className={`p-1 hover:bg-zinc-700 rounded transition-colors ${
                showSupplies ? "text-amber-300" : ""
              }`}
            >
              <Boxes className="w-4 h-4" />
            </button>
          </Tooltip>
          {onAddSectionAfter && (
            <Tooltip content="Add section" side="top" className="inline-flex">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onAddSectionAfter(section);
                }}
                className="p-1 hover:bg-zinc-700 rounded transition-colors"
              >
                <ListPlus className="w-4 h-4" />
              </button>
            </Tooltip>
          )}
          {onAddGoal && (
            <Tooltip content="Add goal" side="top" className="inline-flex">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onAddGoal(section.projectId, section.id);
                }}
                className="p-1 hover:bg-zinc-700 rounded transition-colors"
              >
                <Target className="w-4 h-4" />
              </button>
            </Tooltip>
          )}
          <Tooltip content="Plans" side="top" className="inline-flex">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowPlans(true);
              }}
              className="p-1 hover:bg-zinc-700 rounded transition-colors"
            >
              <FileText className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip content="Edit section" side="top" className="inline-flex">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onSectionEdit(section);
              }}
              className="p-1 hover:bg-zinc-700 rounded transition-colors"
            >
              <Edit className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip content="Delete section" side="top" align="end" className="inline-flex">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onSectionDelete(section.id);
              }}
              className="p-1 hover:bg-zinc-700 rounded transition-colors text-red-400"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </Tooltip>
          <GripVertical className="w-4 h-4 text-zinc-500 cursor-move" />
        </div>
      </div>

      {showPlans && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowPlans(false)}
        >
          <div
            className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-lg bg-zinc-900 p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                Plans — {section.name}
              </h2>
              <button
                type="button"
                onClick={() => setShowPlans(false)}
                className="text-zinc-400 transition-colors hover:text-white"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <PlanPanel ownerType="section" ownerId={section.id} />
          </div>
        </div>
      )}

      {/* Section Content — ml-3 rather than ml-6: the content was
          double-indented against an already-indented header, pushing tasks far
          off the left edge. */}
      {!isCollapsed && (
        <div className="ml-3">
          {/* Section Description */}
          {section.description && (
            <p className="text-sm text-zinc-400 mb-2">{section.description}</p>
          )}

          {/* On-hand supplies scoped to this list, revealed by the header
              Boxes toggle. */}
          {showSupplies && (
            <OnHandSuppliesCard
              projectId={section.projectId}
              scope={{ sectionId: section.id }}
              className="mb-3"
            />
          )}

          {/* Goal-less tasks in this section (or all tasks when no goals). */}
          {goalLessTasks.length > 0 && (
            <div className="mb-2.5">{renderTaskList(goalLessTasks, "root")}</div>
          )}

          {/* Goal sub-groups (each renders its tasks, nested task lists, and
              sub-goals recursively). */}
          {goalsForSection.map((goal) => renderGoalNode(goal))}

          {/* Child sections */}
          {childSections.map((childSection) => (
            <SectionView
              key={childSection.id}
              section={childSection}
              tasks={tasks}
              allTasks={allTasks}
              database={database}
              level={level + 1}
              priorityColor={priorityColor}
              currentUserId={currentUserId}
              completedAccordionKey={completedAccordionKey}
              revealActionsOnHover={revealActionsOnHover}
              scheduledFirst={scheduledFirst}
              dueDateLayout={dueDateLayout}
              bulkSelectMode={bulkSelectMode}
              selectedTaskIds={selectedTaskIds}
              loadingTaskIds={loadingTaskIds}
              animatingOutTaskIds={animatingOutTaskIds}
              optimisticCompletedIds={optimisticCompletedIds}
              sectionTasksBySectionId={sectionTasksBySectionId}
              childSectionsByParentId={childSectionsByParentId}
              goalsBySectionId={goalsBySectionId}
              savingSectionIds={savingSectionIds}
              enableDueDateQuickEdit={enableDueDateQuickEdit}
              onTaskFocus={onTaskFocus}
              onTaskUpdate={onTaskUpdate}
              onLinkDependency={onLinkDependency}
              onTaskToggle={onTaskToggle}
              onTaskEdit={onTaskEdit}
              onTaskDelete={onTaskDelete}
              onTaskSelect={onTaskSelect}
              onSectionEdit={onSectionEdit}
              onSectionDelete={onSectionDelete}
              onAddTask={onAddTask}
              onAddSection={onAddSection}
              onAddSectionAfter={onAddSectionAfter}
              onTaskDrop={onTaskDrop}
              onSectionReorder={onSectionReorder}
              onAddGoal={onAddGoal}
              onCompleteGoal={onCompleteGoal}
              onRenameGoal={onRenameGoal}
              onUpdateGoal={onUpdateGoal}
              onDeleteGoal={onDeleteGoal}
              onTaskDropToGoal={onTaskDropToGoal}
              onSectionDropToGoal={onSectionDropToGoal}
              onSectionDropToSection={onSectionDropToSection}
              onAddTaskToGoal={onAddTaskToGoal}
              onAddSectionToGoal={onAddSectionToGoal}
              onAddSubGoal={onAddSubGoal}
              userId={userId}
            />
          ))}

        </div>
      )}
    </div>
  );
}
