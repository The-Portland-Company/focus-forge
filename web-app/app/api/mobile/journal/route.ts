// Journal API — one route set for the web page (TPC cookie session) and the
// iOS app (bearer token), both through verifyMobileAccessTokenOrPatOrCookie.
import { NextRequest, NextResponse } from 'next/server'
import {
  mobileFailure,
  mobileSuccess,
  verifyMobileAccessTokenOrPatOrCookie,
} from '@/lib/mobile/api'
import {
  JournalValidationError,
  createJournalEntry,
  listJournalEntries,
} from '@/lib/journal/service'
import { buildMultiverseLayout } from '@/lib/journal/multiverse'

// GET /api/mobile/journal — the caller's entries plus the Multiverse layout.
export async function GET(request: NextRequest) {
  try {
    const auth = await verifyMobileAccessTokenOrPatOrCookie(
      request.headers.get('authorization'),
      ['read', 'write', 'admin'],
    )
    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status })
    }

    const entries = await listJournalEntries(auth.user.id)
    return NextResponse.json(
      mobileSuccess({ entries, multiverse: buildMultiverseLayout(entries) }),
    )
  } catch (error) {
    console.error('Failed to list journal entries:', error)
    return NextResponse.json(
      mobileFailure('internal_error', 'Failed to load the journal'),
      { status: 500 },
    )
  }
}

// POST /api/mobile/journal — create an entry.
export async function POST(request: NextRequest) {
  try {
    const auth = await verifyMobileAccessTokenOrPatOrCookie(
      request.headers.get('authorization'),
      ['write', 'admin'],
    )
    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status })
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        mobileFailure('validation_error', 'A JSON body is required'),
        { status: 400 },
      )
    }

    const entry = await createJournalEntry(auth.user.id, body)
    return NextResponse.json(mobileSuccess(entry), { status: 201 })
  } catch (error) {
    if (error instanceof JournalValidationError) {
      return NextResponse.json(mobileFailure('validation_error', error.message), {
        status: 400,
      })
    }
    console.error('Failed to create journal entry:', error)
    return NextResponse.json(
      mobileFailure('internal_error', 'Failed to create the entry'),
      { status: 500 },
    )
  }
}
