import { NextRequest, NextResponse } from "next/server"
import { requireViewerOrUnauthorized } from "@/lib/auth/require-viewer";
import {
  AIMemoryNotFoundError,
  softDeleteMemoryForUser,
  updateMemoryForUser,
} from "@/lib/ai-memory/manual-memories"

// PUT /api/ai-memory/memories/[id] — edit / archive a memory
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    const viewerResult = await requireViewerOrUnauthorized();

    if (viewerResult instanceof NextResponse) return viewerResult;

    const { user } = viewerResult;

    const body = await request.json()
    const { memoryType, inputText, outcome, normalizedSummary, status } =
      body ?? {}

    const memory = await updateMemoryForUser(user.id, id, {
      memoryType,
      inputText,
      outcome,
      normalizedSummary,
      status,
    })

    return NextResponse.json({ memory })
  } catch (error) {
    if (error instanceof AIMemoryNotFoundError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 })
    }
    console.error("PUT /api/ai-memory/memories/[id] error:", error)
    return NextResponse.json(
      { error: "Failed to update memory" },
      { status: 500 },
    )
  }
}

// DELETE /api/ai-memory/memories/[id] — soft-delete
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    const viewerResult = await requireViewerOrUnauthorized();

    if (viewerResult instanceof NextResponse) return viewerResult;

    const { user } = viewerResult;

    await softDeleteMemoryForUser(user.id, id)

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("DELETE /api/ai-memory/memories/[id] error:", error)
    return NextResponse.json(
      { error: "Failed to delete memory" },
      { status: 500 },
    )
  }
}
