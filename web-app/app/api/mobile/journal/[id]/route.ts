import { NextRequest, NextResponse } from 'next/server'
import {
  mobileFailure,
  mobileSuccess,
  verifyMobileAccessTokenOrPatOrCookie,
} from '@/lib/mobile/api'
import {
  JournalValidationError,
  deleteJournalEntry,
  updateJournalEntry,
} from '@/lib/journal/service'

const notFound = () =>
  NextResponse.json(
    mobileFailure('entry_not_found', 'Journal entry not found for current user'),
    { status: 404 },
  )

// PATCH /api/mobile/journal/:id — partial update (send only what changes).
export async function PATCH(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await verifyMobileAccessTokenOrPatOrCookie(
      request.headers.get('authorization'),
      ['write', 'admin'],
    )
    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status })
    }

    const { id } = await props.params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        mobileFailure('validation_error', 'A JSON body is required'),
        { status: 400 },
      )
    }

    const entry = await updateJournalEntry(auth.user.id, id, body)
    if (!entry) return notFound()
    return NextResponse.json(mobileSuccess(entry))
  } catch (error) {
    if (error instanceof JournalValidationError) {
      return NextResponse.json(mobileFailure('validation_error', error.message), {
        status: 400,
      })
    }
    console.error('Failed to update journal entry:', error)
    return NextResponse.json(
      mobileFailure('internal_error', 'Failed to update the entry'),
      { status: 500 },
    )
  }
}

// DELETE /api/mobile/journal/:id — soft delete.
export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await verifyMobileAccessTokenOrPatOrCookie(
      request.headers.get('authorization'),
      ['write', 'admin'],
    )
    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status })
    }

    const { id } = await props.params
    const deleted = await deleteJournalEntry(auth.user.id, id)
    if (!deleted) return notFound()
    return NextResponse.json(mobileSuccess({ id }))
  } catch (error) {
    console.error('Failed to delete journal entry:', error)
    return NextResponse.json(
      mobileFailure('internal_error', 'Failed to delete the entry'),
      { status: 500 },
    )
  }
}
