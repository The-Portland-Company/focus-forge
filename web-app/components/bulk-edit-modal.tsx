"use client"

import { useState, useRef, useEffect } from 'react'
import { X, Calendar, Flag, User, Folder, Repeat2, Trash2, Plus, Mail, Loader2, Check, Merge, Search, UserCheck, Clock, Cpu } from 'lucide-react'
import { LLM_PROVIDERS, LLM_EFFORT_LEVELS, LLM_MODEL_SUGGESTIONS } from '@/lib/llm/assignment'
import { Task, Project, Database, RecurringConfig } from '@/lib/types'
import { RecurringPicker } from '@/components/recurring-picker'
import { serializeRecurringConfig } from '@/lib/recurring-utils'
import { TaskSourceIcon } from '@/components/task-source-icon'
import { UnauthenticatedBadge } from '@/components/unauthenticated-badge';
import {
  ModalMinimizeButton,
  useModalWindow,
} from "@/components/ui/modal-window";

interface BulkEditModalProps {
  isOpen: boolean
  onClose: () => void
  selectedTaskIds: Set<string>
  database: Database
  onApply: (updates: Partial<Task>) => void
  onDelete: () => void
  onMerge?: (parentTaskId: string) => void
  onCreateAndMerge?: (parentName: string) => void
  onInviteUser?: (email: string, firstName: string, lastName: string) => Promise<{ userId: string } | null>
}

export function BulkEditModal({ isOpen, onClose, selectedTaskIds, database, onApply, onDelete, onMerge, onCreateAndMerge, onInviteUser }: BulkEditModalProps) {
  const modalWindow = useModalWindow({
    title: "Bulk edit",
    onRequestClose: onClose,
  });
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [assignedTo, setAssignedTo] = useState<string>('')
  const [assignedToName, setAssignedToName] = useState<string>('')
  const [projectId, setProjectId] = useState<string>('')
  const [dueDate, setDueDate] = useState<string>('')
  const [dueTime, setDueTime] = useState<string>('')
  const [priority, setPriority] = useState<string>('')
  const [recurringConfig, setRecurringConfig] = useState<RecurringConfig | null>(null)
  // Tri-state: '' leaves each task's own value alone, which is the only safe
  // default for a bulk edit — a plain checkbox would force every selected task
  // to one value the moment the modal opened.
  const [requiresHitl, setRequiresHitl] = useState<'' | 'true' | 'false'>('')
  const [llmProvider, setLlmProvider] = useState('')
  const [llmModel, setLlmModel] = useState('')
  const [llmEffort, setLlmEffort] = useState('')
  const [timeEstimate, setTimeEstimate] = useState<string>('')
  const [deadline, setDeadline] = useState<string>('')
  const [startDate, setStartDate] = useState<string>('')
  const [endDate, setEndDate] = useState<string>('')

  // User search state
  const [userSearchQuery, setUserSearchQuery] = useState('')
  const [showUserDropdown, setShowUserDropdown] = useState(false)
  const [showInviteForm, setShowInviteForm] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteFirstName, setInviteFirstName] = useState('')
  const [inviteLastName, setInviteLastName] = useState('')
  const [isInviting, setIsInviting] = useState(false)
  const [inviteError, setInviteError] = useState('')

  // Project dropdown state
  const [showProjectDropdown, setShowProjectDropdown] = useState(false)
  const [projectFilterQuery, setProjectFilterQuery] = useState('')

  // Priority dropdown state
  const [showPriorityDropdown, setShowPriorityDropdown] = useState(false)
  const [priorityFilterQuery, setPriorityFilterQuery] = useState('')

  // Merge state
  const [mergeMode, setMergeMode] = useState<'off' | 'existing' | 'new'>('off')
  const [mergeTargetId, setMergeTargetId] = useState<string>('')
  const [mergeSearchQuery, setMergeSearchQuery] = useState('')
  const [showMergeDropdown, setShowMergeDropdown] = useState(false)
  const [newParentName, setNewParentName] = useState('')

  const userSearchRef = useRef<HTMLDivElement>(null)
  const projectDropdownRef = useRef<HTMLDivElement>(null)
  const priorityDropdownRef = useRef<HTMLDivElement>(null)
  const mergeDropdownRef = useRef<HTMLDivElement>(null)

  // Close dropdowns when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userSearchRef.current && !userSearchRef.current.contains(event.target as Node)) {
        setShowUserDropdown(false)
      }
      if (projectDropdownRef.current && !projectDropdownRef.current.contains(event.target as Node)) {
        setShowProjectDropdown(false)
      }
      if (priorityDropdownRef.current && !priorityDropdownRef.current.contains(event.target as Node)) {
        setShowPriorityDropdown(false)
      }
      if (mergeDropdownRef.current && !mergeDropdownRef.current.contains(event.target as Node)) {
        setShowMergeDropdown(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  if (!isOpen) return null

  // Filter users based on search query
  const filteredUsers = database.users.filter(user => {
    const fullName = `${user.firstName} ${user.lastName}`.toLowerCase()
    const email = user.email?.toLowerCase() || ''
    const query = userSearchQuery.toLowerCase()
    return fullName.includes(query) || email.includes(query)
  })

  const handleSelectUser = (userId: string, userName: string) => {
    setAssignedTo(userId)
    setAssignedToName(userName)
    setUserSearchQuery(userName)
    setShowUserDropdown(false)
  }

  const handleClearUser = () => {
    setAssignedTo('')
    setAssignedToName('')
    setUserSearchQuery('')
  }

  const handleInviteUser = async () => {
    if (!inviteEmail || !inviteFirstName || !inviteLastName) {
      setInviteError('Please fill in all fields')
      return
    }

    // Basic email validation
    if (!inviteEmail.includes('@') || !inviteEmail.includes('.')) {
      setInviteError('Please enter a valid email address')
      return
    }

    setIsInviting(true)
    setInviteError('')

    try {
      if (onInviteUser) {
        const result = await onInviteUser(inviteEmail, inviteFirstName, inviteLastName)
        if (result?.userId) {
          // Select the newly invited user
          const fullName = `${inviteFirstName} ${inviteLastName}`
          handleSelectUser(result.userId, fullName)
          setShowInviteForm(false)
          setInviteEmail('')
          setInviteFirstName('')
          setInviteLastName('')
        }
      }
    } catch (error) {
      console.error('Error inviting user:', error)
      setInviteError('Failed to invite user. Please try again.')
    } finally {
      setIsInviting(false)
    }
  }

  const handleApply = () => {
    // Handle merge into existing task
    if (mergeMode === 'existing' && mergeTargetId && onMerge) {
      onMerge(mergeTargetId)
      onClose()
      return
    }

    // Handle create new task and merge
    if (mergeMode === 'new' && newParentName.trim() && onCreateAndMerge) {
      onCreateAndMerge(newParentName.trim())
      onClose()
      return
    }

    const updates: Record<string, any> = {}

    // Only include fields that have values
    if (assignedTo) {
      updates.assigned_to = assignedTo
    }
    if (projectId) {
      updates.project_id = projectId
    }
    if (dueDate) {
      updates.due_date = dueDate
      if (dueTime) {
        updates.due_time = dueTime
      }
    }
    if (priority) {
      updates.priority = parseInt(priority) as 1 | 2 | 3 | 4
    }
    if (recurringConfig) {
      const serialized = serializeRecurringConfig(recurringConfig)
      if (serialized) {
        updates.recurring_pattern = serialized
      }
    }
    if (requiresHitl !== '') {
      updates.requires_hitl = requiresHitl === 'true'
    }
    if (llmProvider !== '') {
      updates.llm_provider = llmProvider === '__clear__' ? null : llmProvider
    }
    if (llmModel.trim() !== '') {
      updates.llm_model = llmModel.trim() === '__clear__' ? null : llmModel.trim()
    }
    if (llmEffort !== '') {
      updates.llm_effort = llmEffort === '__clear__' ? null : llmEffort
    }
    if (timeEstimate.trim() !== '') {
      const parsed = parseInt(timeEstimate, 10)
      if (Number.isFinite(parsed)) {
        updates.time_estimate = parsed
      }
    }
    if (deadline) {
      updates.deadline = deadline
    }
    if (startDate) {
      updates.start_date = startDate
    }
    if (endDate) {
      updates.end_date = endDate
    }

    // Only apply if there are updates
    if (Object.keys(updates).length > 0) {
      onApply(updates)
      onClose()
    }
  }

  const isMergeReady = (mergeMode === 'existing' && !!mergeTargetId) || (mergeMode === 'new' && !!newParentName.trim())
  const hasChanges =
    assignedTo ||
    projectId ||
    dueDate ||
    priority ||
    recurringConfig ||
    requiresHitl !== '' ||
    llmProvider !== '' ||
    llmModel.trim() !== '' ||
    llmEffort !== '' ||
    timeEstimate.trim() !== '' ||
    deadline ||
    startDate ||
    endDate ||
    isMergeReady

  if (modalWindow.minimized) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div
        style={{ ...modalWindow.panelStyle, position: "relative" }} className="bg-zinc-900 rounded-xl border border-zinc-800 w-full max-w-md mx-4 shadow-2xl flex flex-col max-h-[90vh]">
        <div
          {...modalWindow.dragHandleProps}
          aria-hidden
          className="absolute inset-x-0 top-0 z-0 h-12 rounded-t-xl"
        />
        <ModalMinimizeButton
          onMinimize={modalWindow.minimize}
          className="absolute right-12 top-4 z-20"
        />
        <div className="flex items-center justify-between p-4 border-b border-zinc-800 flex-shrink-0">
          <h2 className="text-lg font-semibold text-white">
            Bulk Edit {selectedTaskIds.size} Task{selectedTaskIds.size > 1 ? 's' : ''}
          </h2>
          <button
            onClick={onClose}
            className="text-zinc-400 hover:text-white transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {/* Assigned To */}
          <div ref={userSearchRef}>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <User className="w-4 h-4" />
              Assigned To
            </label>

            {!showInviteForm ? (
              <div className="relative">
                <input
                  type="text"
                  value={userSearchQuery}
                  onChange={(e) => {
                    setUserSearchQuery(e.target.value)
                    setShowUserDropdown(true)
                    if (!e.target.value) {
                      handleClearUser()
                    }
                  }}
                  onFocus={() => setShowUserDropdown(true)}
                  placeholder="Search users..."
                  className="w-full bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme"
                />
                {userSearchQuery && (
                  <button
                    onClick={handleClearUser}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}

                {/* User dropdown */}
                {showUserDropdown && (
                  <div className="absolute z-10 w-full mt-1 bg-zinc-800 border border-zinc-700 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {/* Unassigned option */}
                    <button
                      onClick={() => {
                        handleClearUser()
                        setShowUserDropdown(false)
                      }}
                      className="w-full px-3 py-2 text-left text-sm text-zinc-400 hover:bg-zinc-700 hover:text-white transition-colors"
                    >
                      Unassigned
                    </button>

                    {filteredUsers.length > 0 ? (
                      filteredUsers.map(user => (
                        <button
                          key={user.id}
                          onClick={() => handleSelectUser(user.id, `${user.firstName} ${user.lastName}`)}
                          className={`w-full px-3 py-2 text-left text-sm transition-colors flex items-center justify-between ${
                            assignedTo === user.id
                              ? 'bg-[rgb(var(--theme-primary-rgb))]/20 text-white'
                              : 'text-white hover:bg-zinc-700'
                          }`}
                        >
                          <span>{user.firstName} {user.lastName}</span>
                          <div className="flex items-center gap-2">
                            {user.email && (
                              <span className="text-xs text-zinc-500">{user.email}</span>
                            )}
                            {assignedTo === user.id && (
                              <Check className="w-4 h-4 text-[rgb(var(--theme-primary-rgb))]" />
                            )}
                          </div>
                        </button>
                      ))
                    ) : userSearchQuery ? (
                      <div className="px-3 py-2 text-sm text-zinc-500">
                        No users found
                      </div>
                    ) : null}

                    {/* Add new user button */}
                    {onInviteUser && (
                      <button
                        onClick={() => {
                          setShowInviteForm(true)
                          setShowUserDropdown(false)
                          // Pre-fill email if search looks like an email
                          if (userSearchQuery.includes('@')) {
                            setInviteEmail(userSearchQuery)
                          }
                        }}
                        className="w-full px-3 py-2 text-left text-sm text-[rgb(var(--theme-primary-rgb))] hover:bg-zinc-700 transition-colors flex items-center gap-2 border-t border-zinc-700"
                      >
                        <Plus className="w-4 h-4" />
                        Invite new user
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* Invite form - contained within the modal */
              <div className="space-y-3 p-3 bg-zinc-800/50 rounded-lg border border-zinc-700">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-white font-medium flex items-center gap-2">
                    <Mail className="w-4 h-4" />
                    Invite New User
                  </span>
                  <button
                    onClick={() => {
                      setShowInviteForm(false)
                      setInviteEmail('')
                      setInviteFirstName('')
                      setInviteLastName('')
                      setInviteError('')
                    }}
                    className="text-zinc-400 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={inviteFirstName}
                    onChange={(e) => setInviteFirstName(e.target.value)}
                    placeholder="First"
                    className="w-full min-w-0 bg-zinc-800 text-white text-sm px-2 py-2 rounded border border-zinc-700 focus:outline-none focus:ring-2 ring-theme"
                  />
                  <input
                    type="text"
                    value={inviteLastName}
                    onChange={(e) => setInviteLastName(e.target.value)}
                    placeholder="Last"
                    className="w-full min-w-0 bg-zinc-800 text-white text-sm px-2 py-2 rounded border border-zinc-700 focus:outline-none focus:ring-2 ring-theme"
                  />
                </div>

                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="Email address"
                  className="w-full bg-zinc-800 text-white text-sm px-3 py-2 rounded border border-zinc-700 focus:outline-none focus:ring-2 ring-theme"
                />

                {inviteError && (
                  <p className="text-xs text-red-400">{inviteError}</p>
                )}

                <button
                  onClick={handleInviteUser}
                  disabled={isInviting || !inviteEmail || !inviteFirstName || !inviteLastName}
                  className="w-full px-3 py-2 text-sm bg-theme-gradient text-white rounded hover:opacity-80 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {isInviting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Sending invite...
                    </>
                  ) : (
                    <>
                      <Mail className="w-4 h-4" />
                      Send Invite & Assign
                    </>
                  )}
                </button>

                <p className="text-xs text-zinc-500">
                  User will be assigned immediately and receive an email invitation to join.
                </p>
              </div>
            )}
          </div>

          {/* Project */}
          <div ref={projectDropdownRef}>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <Folder className="w-4 h-4" />
              Project
            </label>
            <div className="relative">
              {showProjectDropdown ? (
                <input
                  type="text"
                  value={projectFilterQuery}
                  onChange={(e) => setProjectFilterQuery(e.target.value)}
                  placeholder="Search projects..."
                  className="w-full bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme"
                  autoFocus
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setShowProjectDropdown(true)
                    setProjectFilterQuery('')
                  }}
                  className="w-full bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme flex items-center justify-between"
                >
                  {projectId ? (() => {
                    const project = database.projects.find(p => p.id === projectId)
                    return project ? (
                      <div className="flex items-center gap-2">
                        <div
                          className="w-3 h-3 rounded-full flex-shrink-0"
                          style={{ backgroundColor: project.color }}
                        />
                        <span>{project.name}</span>
                      </div>
                    ) : <span className="text-zinc-400">Select a project</span>
                  })() : <span className="text-zinc-400">Select a project</span>}
                  <svg className="w-4 h-4 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              )}

              {showProjectDropdown && (
                <div className="absolute z-10 w-full mt-1 bg-zinc-800 border border-zinc-700 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                  <button
                    onClick={() => {
                      setProjectId('')
                      setShowProjectDropdown(false)
                      setProjectFilterQuery('')
                    }}
                    className="w-full px-3 py-2 text-left text-sm text-zinc-400 hover:bg-zinc-700 hover:text-white transition-colors"
                  >
                    No Project
                  </button>
                  {database.projects
                    .filter(p => !p.archived && p.name.toLowerCase().includes(projectFilterQuery.toLowerCase()))
                    .map(project => (
                      <button
                        key={project.id}
                        onClick={() => {
                          setProjectId(project.id)
                          setShowProjectDropdown(false)
                          setProjectFilterQuery('')
                        }}
                        className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 transition-colors ${
                          projectId === project.id
                            ? 'bg-[rgb(var(--theme-primary-rgb))]/20 text-white'
                            : 'text-zinc-300 hover:bg-zinc-700'
                        }`}
                      >
                        <div
                          className="w-3 h-3 rounded-full flex-shrink-0"
                          style={{ backgroundColor: project.color }}
                        />
                        <span className="flex-1">{project.name}</span>
                        {projectId === project.id && (
                          <Check className="w-4 h-4 text-[rgb(var(--theme-primary-rgb))]" />
                        )}
                      </button>
                    ))}
                  {projectFilterQuery && database.projects.filter(p =>
                    !p.archived && p.name.toLowerCase().includes(projectFilterQuery.toLowerCase())
                  ).length === 0 && (
                    <div className="px-3 py-2 text-sm text-zinc-500">No projects found</div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Due Date & Time */}
          <div>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <Calendar className="w-4 h-4" />
              Due Date & Time
            </label>
            <div className="flex gap-2">
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="flex-1 bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme themed-date-input"
              />
              <input
                type="time"
                value={dueTime}
                onChange={(e) => setDueTime(e.target.value)}
                className="w-28 bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme themed-date-input"
              />
            </div>
          </div>

          {/* Priority */}
          <div ref={priorityDropdownRef}>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <Flag className="w-4 h-4" />
              Priority
            </label>
            <div className="relative">
              {showPriorityDropdown ? (
                <input
                  type="text"
                  value={priorityFilterQuery}
                  onChange={(e) => setPriorityFilterQuery(e.target.value)}
                  placeholder="Search priority..."
                  className="w-full bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme"
                  autoFocus
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setShowPriorityDropdown(true)
                    setPriorityFilterQuery('')
                  }}
                  className="w-full bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme flex items-center justify-between"
                >
                  {priority ? (
                    <div className="flex items-center gap-2">
                      <div className={`w-3 h-3 rounded-full flex-shrink-0 ${
                        priority === '1' ? 'bg-red-500' :
                        priority === '2' ? 'bg-orange-500' :
                        priority === '3' ? 'bg-blue-500' :
                        'bg-zinc-500'
                      }`} />
                      <span>Priority {priority} {priority === '1' ? '(Highest)' : priority === '4' ? '(Lowest)' : ''}</span>
                    </div>
                  ) : <span className="text-zinc-400">Select priority</span>}
                  <svg className="w-4 h-4 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              )}

              {showPriorityDropdown && (
                <div className="absolute z-10 w-full mt-1 bg-zinc-800 border border-zinc-700 rounded-lg shadow-lg overflow-hidden">
                  <button
                    onClick={() => {
                      setPriority('')
                      setShowPriorityDropdown(false)
                      setPriorityFilterQuery('')
                    }}
                    className="w-full px-3 py-2 text-left text-sm text-zinc-400 hover:bg-zinc-700 hover:text-white transition-colors"
                  >
                    No Priority
                  </button>
                  {[
                    { value: '1', label: 'Priority 1 (Highest)', color: 'bg-red-500' },
                    { value: '2', label: 'Priority 2 (High)', color: 'bg-orange-500' },
                    { value: '3', label: 'Priority 3 (Medium)', color: 'bg-blue-500' },
                    { value: '4', label: 'Priority 4 (Lowest)', color: 'bg-zinc-500' },
                  ]
                    .filter(p => p.label.toLowerCase().includes(priorityFilterQuery.toLowerCase()) ||
                                 `p${p.value}`.includes(priorityFilterQuery.toLowerCase()))
                    .map((p) => (
                      <button
                        key={p.value}
                        onClick={() => {
                          setPriority(p.value)
                          setShowPriorityDropdown(false)
                          setPriorityFilterQuery('')
                        }}
                        className={`w-full px-3 py-2.5 text-left text-sm flex items-center gap-2 transition-colors ${
                          priority === p.value
                            ? 'bg-[rgb(var(--theme-primary-rgb))]/20 text-white'
                            : 'text-zinc-300 hover:bg-zinc-700'
                        }`}
                      >
                        <div className={`w-3 h-3 rounded-full flex-shrink-0 ${p.color}`} />
                        <span className="flex-1">{p.label}</span>
                        {priority === p.value && (
                          <Check className="w-4 h-4 text-[rgb(var(--theme-primary-rgb))]" />
                        )}
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>

          {/* Recurring */}
          <div>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <Repeat2 className="w-4 h-4" />
              Recurring
            </label>
            <RecurringPicker value={recurringConfig} onChange={setRecurringConfig} />
          </div>

          {/* Requires Human in the Loop */}
          <div>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <UserCheck className="w-4 h-4" />
              Requires Human in the Loop (HITL)
            </label>
            <div className="flex items-center gap-1">
              {([
                { value: '' as const, label: 'Leave unchanged' },
                { value: 'true' as const, label: 'Require' },
                { value: 'false' as const, label: "Don't require" },
              ]).map((option) => (
                <button
                  key={option.value || 'leave'}
                  type="button"
                  onClick={() => setRequiresHitl(option.value)}
                  aria-pressed={requiresHitl === option.value}
                  className={`rounded-lg px-3 py-1.5 text-xs transition-colors ${
                    requiresHitl === option.value
                      ? 'bg-zinc-700 text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>


          {/* LLM assignment */}
          <div>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <Cpu className="w-4 h-4" />
              LLM assignment
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                value={llmProvider}
                onChange={(e) => setLlmProvider(e.target.value)}
                aria-label="LLM provider"
                className="w-full bg-zinc-800 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ring-theme"
              >
                <option value="">Provider: leave unchanged</option>
                <option value="__clear__">Clear provider</option>
                {LLM_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
              <input
                list="bulk-llm-model-suggestions"
                value={llmModel}
                onChange={(e) => setLlmModel(e.target.value)}
                aria-label="LLM model"
                placeholder="Model: leave unchanged"
                className="w-full bg-zinc-800 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ring-theme"
              />
              <datalist id="bulk-llm-model-suggestions">
                <option value="__clear__">Clear model</option>
                {(LLM_MODEL_SUGGESTIONS[llmProvider] ?? Object.values(LLM_MODEL_SUGGESTIONS).flat()).map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </datalist>
              <select
                value={llmEffort}
                onChange={(e) => setLlmEffort(e.target.value)}
                aria-label="LLM effort"
                className="w-full bg-zinc-800 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ring-theme"
              >
                <option value="">Effort: leave unchanged</option>
                <option value="__clear__">Clear effort</option>
                {LLM_EFFORT_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>{lvl}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Time Estimate */}
          <div>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <Clock className="w-4 h-4" />
              Time Estimate
            </label>
            <input
              type="number"
              min="0"
              value={timeEstimate}
              onChange={(e) => setTimeEstimate(e.target.value)}
              placeholder="Minutes"
              className="w-full bg-zinc-800 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ring-theme transition-all [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
          </div>

          {/* Deadline */}
          <div>
            <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
              <Calendar className="w-4 h-4" />
              Deadline
            </label>
            <input
              type="date"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              className="w-full bg-zinc-800 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ring-theme transition-all themed-date-input"
            />
          </div>

          {/* Start / End dates */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
                <Calendar className="w-4 h-4" />
                Start Date
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full bg-zinc-800 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ring-theme transition-all themed-date-input"
              />
            </div>
            <div>
              <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
                <Calendar className="w-4 h-4" />
                End Date
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full bg-zinc-800 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 ring-theme transition-all themed-date-input"
              />
            </div>
          </div>

          {/* Merge Into */}
          {(onMerge || onCreateAndMerge) && (
            <div>
              <label className="flex items-center gap-2 text-sm text-zinc-400 mb-2">
                <Merge className="w-4 h-4" />
                Merge as Subtasks
              </label>

              {/* Mode pills */}
              <div className="flex items-center gap-2 mb-3">
                <button
                  type="button"
                  onClick={() => {
                    setMergeMode(mergeMode === 'existing' ? 'off' : 'existing')
                    setMergeTargetId('')
                    setMergeSearchQuery('')
                    setNewParentName('')
                  }}
                  className={`px-3 py-1.5 rounded-full text-sm transition-all ${
                    mergeMode === 'existing'
                      ? 'bg-theme-gradient text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  Existing Task
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMergeMode(mergeMode === 'new' ? 'off' : 'new')
                    setMergeTargetId('')
                    setMergeSearchQuery('')
                    setNewParentName('')
                  }}
                  className={`px-3 py-1.5 rounded-full text-sm transition-all ${
                    mergeMode === 'new'
                      ? 'bg-theme-gradient text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  New Task
                </button>
                {mergeMode !== 'off' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMergeMode('off')
                      setMergeTargetId('')
                      setMergeSearchQuery('')
                      setNewParentName('')
                    }}
                    className="p-1.5 text-zinc-500 hover:text-white transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Existing task search */}
              {mergeMode === 'existing' && (
                <div ref={mergeDropdownRef} className="relative">
                  {mergeTargetId ? (
                    <div className="flex items-center gap-2 bg-zinc-800 rounded-lg px-3 py-2.5 border border-zinc-700">
                      <span className="text-sm text-white flex-1 truncate">
                        {database.tasks.find(t => t.id === mergeTargetId)?.name || 'Unknown task'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setMergeTargetId('')
                          setMergeSearchQuery('')
                        }}
                        className="text-zinc-500 hover:text-white"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                        <input
                          type="text"
                          value={mergeSearchQuery}
                          onChange={(e) => {
                            setMergeSearchQuery(e.target.value)
                            setShowMergeDropdown(true)
                          }}
                          onFocus={() => setShowMergeDropdown(true)}
                          placeholder="Search for parent task..."
                          className="w-full bg-zinc-800 text-white text-sm pl-9 pr-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme"
                        />
                      </div>

                      {showMergeDropdown && (
                        <div className="absolute z-10 w-full mt-1 bg-zinc-800 border border-zinc-700 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                          {database.tasks
                            .filter(t => {
                              if (selectedTaskIds.has(t.id)) return false
                              if (!mergeSearchQuery) return !t.completed
                              return t.name.toLowerCase().includes(mergeSearchQuery.toLowerCase())
                            })
                            .slice(0, 20)
                            .map(t => (
                              <button
                                key={t.id}
                                type="button"
                                onClick={() => {
                                  setMergeTargetId(t.id)
                                  setMergeSearchQuery('')
                                  setShowMergeDropdown(false)
                                }}
                                className="w-full px-3 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-700 transition-colors flex items-center gap-2"
                              >
                                <TaskSourceIcon source={(t as any).source} sourceUrl={(t as any).sourceUrl} />
<UnauthenticatedBadge task={(t as any)} />
                                <span className="truncate">{t.name}</span>
                                {t.completed && (
                                  <span className="text-xs text-zinc-500 flex-shrink-0">Done</span>
                                )}
                              </button>
                            ))}
                          {database.tasks.filter(t =>
                            !selectedTaskIds.has(t.id) &&
                            t.name.toLowerCase().includes(mergeSearchQuery.toLowerCase())
                          ).length === 0 && (
                            <div className="px-3 py-2 text-sm text-zinc-500">No tasks found</div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* New task name input */}
              {mergeMode === 'new' && (
                <input
                  type="text"
                  value={newParentName}
                  onChange={(e) => setNewParentName(e.target.value)}
                  placeholder="New parent task name..."
                  className="w-full bg-zinc-800 text-white text-sm px-3 py-2.5 rounded-lg border border-zinc-700 focus:outline-none focus:ring-2 ring-theme placeholder:text-zinc-600"
                  autoFocus
                />
              )}
            </div>
          )}

        </div>

        <div className="flex items-center justify-between p-4 border-t border-zinc-800 flex-shrink-0">
          {/* Delete button on the left */}
          <div className="relative group">
            {!showDeleteConfirm ? (
              <button
                onClick={() => setShowDeleteConfirm(true)}
                className="p-2 text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-lg transition-colors"
              >
                <Trash2 className="w-5 h-5" />
              </button>
            ) : (
              <div className="flex items-center gap-2 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-1.5">
                <span className="text-sm text-red-400">Delete {selectedTaskIds.size}?</span>
                <button
                  onClick={() => setShowDeleteConfirm(false)}
                  className="p-1 text-zinc-400 hover:text-white transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    onDelete()
                    onClose()
                  }}
                  className="p-1 text-red-400 hover:text-red-300 transition-colors"
                >
                  <Check className="w-4 h-4" />
                </button>
              </div>
            )}
            {!showDeleteConfirm && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-black text-white text-xs rounded whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                Delete {selectedTaskIds.size} task{selectedTaskIds.size > 1 ? 's' : ''}
              </div>
            )}
          </div>

          {/* Cancel and Apply buttons on the right */}
          <div className="flex items-center gap-2">
            <div className="relative group">
              <button
                onClick={onClose}
                className="p-2 text-zinc-400 hover:text-white hover:bg-zinc-800 rounded-lg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-black text-white text-xs rounded whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                Cancel
              </div>
            </div>
            <div className="relative group">
              <button
                onClick={handleApply}
                disabled={!hasChanges}
                className="p-2 bg-theme-gradient text-white rounded-lg hover:opacity-80 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Check className="w-5 h-5" />
              </button>
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-black text-white text-xs rounded whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                Apply Changes
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
