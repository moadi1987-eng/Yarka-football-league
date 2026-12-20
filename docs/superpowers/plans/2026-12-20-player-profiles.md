# Yarka League player profiles and attendance

The player opens הפרופיל שלי independently of match registration. The personal card shows an editable name, age, foot, optional playing role, private photo, join date, upcoming teams and bench position, past signups, attendance and rating progress. The manager sees the weighted mean, the number of votes and a private WhatsApp action for the selected recipient. Only the manager edits phone numbers. The role is descriptive and never affects ratings or teams.

1. Test and implement the attendance migration, history and per-match controls. Distinguish withdrawal, initial decline, bench, attendance, no-show and unmarked signups. Cancelled games are excluded.
2. Test and implement the profile migration and device authentication. Use manager-issued, single-use codes delivered by the manager via WhatsApp. Require a valid player session for profile data and personal votes. Restrict received scores and administrative operations to the existing manager allowlist. Keep game registration unchanged.
3. Test and implement the player card, private photo resizing, history, progress, key navigation and manager sharing. Verify private recipients and absent ratings. Update the Hebrew and English brand across the app, installation and share text.
4. Verify browser, database and notification suites. Exercise combined migrations in a rollback. Apply the approved changes and publish main, then compare the live assets, check manager-only permissions and verify the app with simulated players. Do not contact real players.
