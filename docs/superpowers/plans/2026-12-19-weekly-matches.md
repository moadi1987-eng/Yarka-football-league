# Weekly football registration implementation plan

**Goal**  Keep Wednesday 20:00–22:00 and Saturday 08:00–10:00 reserved automatically. Give each date a shareable attendance poll with a configurable opening on the previous day.

**Architecture**  Retain the static Hebrew React client. Supabase stores dated matches, court reservations, replies and published teams. A daily database job extends the schedule. The database enforces the entry window. WhatsApp's share dialog lets the organizer choose the existing group.

**Global constraints**  Use Asia/Jerusalem throughout. No credentials in version control or automatic messages. Preserve existing bookings and approval workflows. Standalone registration asks for a phone number and name, then offers optional ratings without a match list. A shared invitation targets one date. Remember sign-ins on the user's chosen device. The administrator can change a date separately, pause a series, review the split and share it.

## Review focus

1. Preserve a previously approved matching booking during the first schedule run.
2. Keep a cancelled or moved occurrence from reappearing on refresh.
3. Test the previous day and Israel time at seasonal clock changes.
4. Verify first 18 by entry order and promotion on cancellation.
5. Reject a stale split and keep ratings separate from public lineups.

## Implementation

- [x] Add an isolated database fixture for the migration. Check that generating the same dates twice does not duplicate bookings. Test opening gates, cancellation and promotion. Implement the SQL transaction in supabase/migrations.
- [x] Test the 13, 16, 18 and overflow cases in Node. Implement balance.js with three teams, no position preference in futsal, weighted strength and manual swaps.
- [x] Test Israel dates in schedule.js. Add recurring controls and the single-game editor. Integrate date-aware availability and the weekly board into index.html.
- [x] Test a direct game link, remembered identity, RSVP, ratings, sharing and admin tools with synthetic data. Integrate match-ui.js and enforce registration limits in Supabase.
- [x] Review the diff, run the complete suite, apply the verified migration, push the tested main commit, check both Vercel deployments and compare the live app to the release.
