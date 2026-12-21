"use client"

import { useMemo, useState } from 'react'
import { Calendar, Hash, Link2, AlertCircle, MoveRight, X } from 'lucide-react'
import { Task, Project, Database } from '@/lib/types'
import { format, isToday, isTomorrow, isThisWeek, addDays, startOfWeek, endOfWeek, isPast, isFuture } from 'date-fns'
import { getBlockedTaskIds } from '@/lib/dependency-utils'
import { useIsMobile } from '@/hooks/use-is-mobile'
import { TaskSourceIcon } from '@/components/task-source-icon'
import { UnauthenticatedBadge } from '@/components/unauthenticated-badge';

interface KanbanViewProps {
  tasks: Task[]
  allTasks?: Task[] // For dependency checking
  projects: Project[]
  onTaskToggle: (taskId: string) => void
  onTaskEdit: (task: Task) => void
  onTaskUpdate: (taskId: string, updates: Partial<Task>) => void
  dateType?: 'dueDate' | 'deadline' // Which date field to use for grouping
}

interface KanbanColumn {
  id: string
  title: string
  tasks: Task[]
}

export function KanbanView({ tasks, allTasks, projects, onTaskToggle, onTaskEdit, onTaskUpdate, dateType = 'dueDate' }: KanbanViewProps) {
  const [draggedTask, setDraggedTask] = useState<Task | null>(null)
  const [dragOverColumn, setDragOverColumn] = useState<string | null>(null)
  const [moveMenuTask, setMoveMenuTask] = useState<Task | null>(null)
  const isMobile = useIsMobile()
  const blockedTaskIds = useMemo(
    () => (allTasks ? getBlockedTaskIds(allTasks) : new Set<string>()),
    [allTasks],
  )

  // Helper function to get project by ID
  const getProject = (projectId: string) => projects.find(p => p.id === projectId)

  // Group tasks by date categories
  const groupTasksByDate = (): KanbanColumn[] => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    
    const tomorrow = addDays(today, 1)
    const weekStart = startOfWeek(today, { weekStartsOn: 1 }) // Monday
    const weekEnd = endOfWeek(today, { weekStartsOn: 1 }) // Sunday
    
    const columns: KanbanColumn[] = [
      { id: 'overdue', title: 'Overdue', tasks: [] },
      { id: 'today', title: 'Today', tasks: [] },
      { id: 'tomorrow', title: 'Tomorrow', tasks: [] },
      { id: 'this-week', title: 'This Week', tasks: [] },
      { id: 'next-week', title: 'Next Week', tasks: [] },
      { id: 'later', title: 'Later', tasks: [] }
    ]

    // Sort tasks into columns
    tasks.forEach(task => {
      const dueDate = (task as any).due_date ?? task.dueDate
      const dateValue = dateType === 'deadline' ? task.deadline : dueDate
      if (!dateValue) return
      
      const taskDate = new Date(dateValue)
      taskDate.setHours(0, 0, 0, 0)
      
      if (taskDate < today) {
        columns[0].tasks.push(task) // Overdue
      } else if (isToday(taskDate)) {
        columns[1].tasks.push(task) // Today
      } else if (isTomorrow(taskDate)) {
        columns[2].tasks.push(task) // Tomorrow
      } else if (isThisWeek(taskDate) && taskDate > tomorrow) {
        columns[3].tasks.push(task) // This Week
      } else if (taskDate >= addDays(weekEnd, 1) && taskDate <= addDays(weekEnd, 7)) {
        columns[4].tasks.push(task) // Next Week
      } else {
        columns[5].tasks.push(task) // Later
      }
    })

    // Sort tasks within each column by the selected date type
    columns.forEach(column => {
      column.tasks.sort((a, b) => {
        const aDueDate = (a as any).due_date ?? a.dueDate
        const bDueDate = (b as any).due_date ?? b.dueDate
        const aDate = dateType === 'deadline' ? a.deadline : aDueDate
        const bDate = dateType === 'deadline' ? b.deadline : bDueDate
        if (!aDate || !bDate) return 0
        const dateA = new Date(aDate).getTime()
        const dateB = new Date(bDate).getTime()
        return dateA - dateB
      })
    })

    return columns
  }

  // Move a task into the date bucket represented by `columnId`. Shared by
  // mouse drag-and-drop (desktop) and the touch fallback move menu (mobile).
  const moveTaskToColumn = (task: Task, columnId: string) => {
    const taskDueDate = (task as any).due_date ?? task.dueDate
    const currentDateValue = dateType === 'deadline' ? task.deadline : taskDueDate
    let newDate: string | undefined = currentDateValue
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    switch (columnId) {
      case 'overdue':
        // Keep the original date (it's already overdue)
        break
      case 'today':
        newDate = format(today, 'yyyy-MM-dd')
        break
      case 'tomorrow':
        newDate = format(addDays(today, 1), 'yyyy-MM-dd')
        break
      case 'this-week': {
        const daysUntilWeekEnd = 7 - today.getDay()
        const targetDay = Math.min(3, daysUntilWeekEnd)
        newDate = format(addDays(today, targetDay), 'yyyy-MM-dd')
        break
      }
      case 'next-week': {
        const daysUntilNextMonday = ((1 - today.getDay() + 7) % 7) || 7
        newDate = format(addDays(today, daysUntilNextMonday + 7), 'yyyy-MM-dd')
        break
      }
      case 'later':
        newDate = format(addDays(today, 14), 'yyyy-MM-dd')
        break
    }

    if (newDate !== currentDateValue) {
      const updateField: Record<string, any> =
        dateType === 'deadline' ? { deadline: newDate } : { due_date: newDate }
      onTaskUpdate(task.id, updateField)
    }
  }

  const handleDragStart = (e: React.DragEvent, task: Task) => {
    setDraggedTask(task)
    e.dataTransfer.effectAllowed = 'move'
  }

  const handleDragOver = (e: React.DragEvent, columnId: string) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDragOverColumn(columnId)
  }

  const handleDragLeave = () => {
    setDragOverColumn(null)
  }

  const handleDrop = (e: React.DragEvent, columnId: string) => {
    e.preventDefault()
    setDragOverColumn(null)
    
    if (!draggedTask) return

    moveTaskToColumn(draggedTask, columnId)
    setDraggedTask(null)
  }

  const columns = groupTasksByDate()

  return (
    <>
    <div className="flex gap-4 overflow-x-auto pb-4 snap-x snap-mandatory scroll-smooth">
      {columns.map(column => (
        <div
          key={column.id}
          className={`flex-shrink-0 w-[85vw] min-w-0 md:w-[20%] md:min-w-[300px] bg-zinc-900 rounded-lg p-4 snap-start ${
            dragOverColumn === column.id ? 'ring-2 ring-zinc-600' : ''
          }`}
          onDragOver={(e) => handleDragOver(e, column.id)}
          onDragLeave={handleDragLeave}
          onDrop={(e) => handleDrop(e, column.id)}
        >
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-white">{column.title}</h3>
            {column.tasks.length > 0 && (
              <span className="text-xs text-zinc-400 bg-zinc-800 px-2 py-1 rounded">
                {column.tasks.length}
              </span>
            )}
          </div>
          
          <div className="space-y-2">
            {column.tasks.map(task => {
              const project = getProject(task.projectId)
              const isBlocked = blockedTaskIds.has(task.id)
              
              return (
                <div
                  key={task.id}
                  draggable={!isMobile}
                  onDragStart={(e) => handleDragStart(e, task)}
                  className={`bg-zinc-800 rounded-lg p-3 transition-colors ${
                    isMobile ? '' : 'cursor-move hover:bg-zinc-700'
                  } ${
                    draggedTask?.id === task.id ? 'opacity-50' : ''
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={task.completed}
                      onChange={() => {
                        if (!isBlocked) {
                          onTaskToggle(task.id)
                        }
                      }}
                      disabled={isBlocked}
                      className={`mt-0.5 rounded border-zinc-600 focus:ring-offset-0 bg-zinc-700 ${
                        isBlocked
                          ? 'text-zinc-500 cursor-not-allowed' 
                          : 'text-red-500 focus:ring-red-500'
                      }`}
                      title={isBlocked ? 'Complete dependencies first' : ''}
                    />
                    
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <TaskSourceIcon source={task.source} sourceUrl={task.sourceUrl} />
<UnauthenticatedBadge task={task} />
                        <div
                          onClick={() => onTaskEdit(task)}
                          className={`text-sm cursor-pointer ${
                            task.completed ? 'line-through text-zinc-500' :
                            isBlocked ? 'text-zinc-400' :
                            'text-white hover:text-zinc-300'
                          }`}
                        >
                          {task.name}
                        </div>
                        {isBlocked && !task.completed && (
                          <div className="flex items-center gap-1 text-[rgb(var(--theme-primary-rgb))]" title="Task is blocked by dependencies">
                            <Link2 className="w-3 h-3" />
                            <span className="text-xs">Blocked</span>
                          </div>
                        )}
                      </div>
                      
                      {task.description && (
                        <p className="text-xs text-zinc-400 mt-1 line-clamp-2">
                          {task.description}
                        </p>
                      )}
                      
                      <div className="flex items-center gap-3 mt-2">
                        {project && (
                          <div className="flex items-center gap-1">
                            <Hash className="w-3 h-3" style={{ color: project.color }} />
                            <span className="text-xs text-zinc-400">{project.name}</span>
                          </div>
                        )}
                        
                        {((task as any).due_date ?? task.dueDate) && (
                          <div className="flex items-center gap-1 text-xs text-zinc-400">
                            <Calendar className="w-3 h-3" />
                            {format(new Date((task as any).due_date ?? task.dueDate), 'MMM d')}
                          </div>
                        )}
                        
                        {task.deadline && (
                          <span className="text-xs text-red-400">
                            Deadline: {format(new Date(task.deadline), 'MMM d')}
                          </span>
                        )}
                      </div>
                    </div>

                    {isMobile && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setMoveMenuTask(task)
                        }}
                        className="mt-0.5 shrink-0 rounded-md p-1 text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-white"
                        title="Move task"
                        aria-label="Move task"
                      >
                        <MoveRight className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
            
            {column.tasks.length === 0 && (
              <div className="text-center py-8 text-zinc-500 text-sm">
                No tasks
              </div>
            )}
          </div>
        </div>
      ))}
    </div>

    {/* Touch fallback: move menu opened from a card's move button. Lets touch
        users reschedule a task into another column without native drag. */}
    {moveMenuTask && (
      <div
        className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        onClick={() => setMoveMenuTask(null)}
      >
        <div
          className="w-full max-w-md rounded-t-2xl bg-zinc-900 p-4 sm:rounded-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-3 flex items-center justify-between">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-white">Move task</h3>
              <p className="truncate text-xs text-zinc-400">{moveMenuTask.name}</p>
            </div>
            <button
              type="button"
              onClick={() => setMoveMenuTask(null)}
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="space-y-1">
            {columns.map((column) => (
              <button
                key={column.id}
                type="button"
                onClick={() => {
                  moveTaskToColumn(moveMenuTask, column.id)
                  setMoveMenuTask(null)
                }}
                className="flex w-full items-center justify-between rounded-lg px-3 py-3 text-left text-sm text-white transition-colors hover:bg-zinc-800"
              >
                <span>{column.title}</span>
                <MoveRight className="w-4 h-4 text-zinc-500" />
              </button>
            ))}
          </div>
        </div>
      </div>
    )}
    </>
  )
}
