import { NextRequest, NextResponse } from "next/server"
import { requireViewerOrUnauthorized } from "@/lib/auth/require-viewer";
import {
  createManualMemory,
  listMemoriesForUser,
} from "@/lib/ai-memory/manual-memories"

// GET /api/ai-memory/memories — all non-deleted memories for the user
export async function GET() {
  try {
    const viewerResult = await requireViewerOrUnauthorized();

    if (viewerResult instanceof NextResponse) return viewerResult;

    const { user } = viewerResult;

    const memories = await listMemoriesForUser(user.id)

    return NextResponse.json({ memories })
  } catch (error) {
    console.error("GET /api/ai-memory/memories error:", error)
    return NextResponse.json(
      { error: "Failed to fetch memories" },
      { status: 500 },
    )
  }
}

// POST /api/ai-memory/memories — manually create a memory
export async function POST(request: NextRequest) {
  try {
    const viewerResult = await requireViewerOrUnauthorized();

    if (viewerResult instanceof NextResponse) return viewerResult;

    const { user } = viewerResult;

    const body = await request.json()
    const { memoryType, inputText, outcome, normalizedSummary } = body ?? {}

    if (!memoryType || !inputText) {
      return NextResponse.json(
        { error: "memoryType and inputText are required" },
        { status: 400 },
      )
    }

    const memory = await createManualMemory(user.id, {
      memoryType,
      inputText,
      outcome,
      normalizedSummary,
    })

    return NextResponse.json({ memory })
  } catch (error) {
    console.error("POST /api/ai-memory/memories error:", error)
    return NextResponse.json(
      { error: "Failed to create memory" },
      { status: 500 },
    )
  }
}
