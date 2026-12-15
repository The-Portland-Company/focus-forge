/** Invented notes and request wordings for a fictional library booking app. Only the shapes matter. */
export const NOTES_A = `Planning notes
Loans Desk
• Overdue fines keep adding up after a book is returned
• Add a renewal button next to each borrowed title
Room Booking
• Booking a study room twice for the same slot should show a clear warning
• Renaming a saved reading list leaves the old name visible beside the new one
• Make sure the rename replaces the old name
Event Calendar
• Renaming a saved shelf leaves the old name in the sidebar
• Make sure the rename replaces the old name
• Printing a loan slip fails with the message “Choose a Printer”
Catalogue Search
• Filter results by author/genre/year
• Show cover thumbnails in the result list – readers would like to browse visually
Account Settings
• Add a cancel link to the options menu
• Remove the grey banner that stays on screen after login
• Remove the extra footer that shows up on narrow screens
Reports
• Export the monthly loan totals as a spreadsheet file
Notice Board
• Display opening hours on the front page
[screenshot: hours table with a red box around the weekend rows]
• Printing a loan slip fails with the message “Choose a Printer”`;

/** Request number -> notes and client wording. #12 has no source line. */
export const REQUESTS: Array<{ n: number; notes: string; wording: string }> = [
  { n: 1, notes: NOTES_A, wording: "Overdue fines keep adding up after a book is returned" },
  { n: 2, notes: NOTES_A, wording: "Add a renewal button next to each borrowed title" },
  { n: 3, notes: NOTES_A, wording: "Booking a study room twice … should show a clear warning" },
  { n: 4, notes: NOTES_A, wording: "Renaming a saved reading list/shelf leaves the old name visible. Make sure the rename replaces the old name" },
  { n: 5, notes: NOTES_A, wording: "Let readers filter results by author/genre" },
  { n: 6, notes: NOTES_A, wording: "Show cover thumbnails in the result list... readers would like to browse visually" },
  { n: 7, notes: NOTES_A, wording: "Get rid of the grey banner that stays on screen after login" },
  { n: 8, notes: NOTES_A, wording: "Remove the extra footer that shows up on narrow screens" },
  { n: 9, notes: NOTES_A, wording: "Export monthly loan totals as a spreadsheet" },
  { n: 10, notes: NOTES_A, wording: "Display opening hours on the front page" },
  { n: 11, notes: NOTES_A, wording: "Printing a loan slip fails with the message 'Choose a Printer'" },
  { n: 12, notes: NOTES_A, wording: "(follow-on from items 3-4)" },
];
