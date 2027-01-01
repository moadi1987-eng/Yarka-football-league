# YARKA LEAGUE

A Hebrew, right-to-left site for court reservations and futsal attendance. Vercel serves the static app. Supabase stores bookings, recurring games, responses and ratings.

## Clubs and permissions

The site owner wears a gold captain's armband with a crown. Appointed club managers wear a white armband in their club. To link the gold armband to an approved player in the selected club, the owner opens ניהול ← שחקנים ודירוגים ← כרטיסי שחקנים, opens their own player profile and chooses זה הכרטיס שלי · שיוך סרט זהב. The same control can remove the link. Armbands identify appointments, independently of whether the device is currently signed in. They have no effect on access, ratings or team selection.

Apply `20261231040000_club_captains.sql` for the club-specific player badges. The club context returns approved player IDs with their display roles. The shared image uses only the band color. A phone change, blocked profile or removal clears the link. Names and phone numbers never determine which shirt gets the badge.

The home screen shows the current club name in the owner's club selector. The adjacent WhatsApp button prepares a public invitation to that club. Under ניהול → ניהול קבוצות create a club, rename it, choose its badge and color, freeze or reactivate it, and manage appointments. מעבר לניהול הקבוצה opens the selected club’s dashboard. Club 1 holds the original league and retains the original row IDs. Teams within a match and permanent clubs are separate concepts.

Share the public player link under הזמנת שחקנים לקבוצה. The player opens הרשמה לליגה and signs up with the same number in each club. A new player always starts pending, including approved court-booking users. Approve each membership separately under שחקנים ודירוגים → כרטיסי שחקנים. Each club has its own player ID, profile, ratings, match registrations, reports and device proof. Blocking or changing a player in one club leaves the others unchanged. A phone number alone grants no management privileges.

When a browser remembers the same player number in multiple clubs, the home selector shows the active club's name and badge. Players can switch to another remembered club, including a pending membership. Only the site owner sees the invitation shortcut in this selector. With one remembered club the player sees the regular club label. The destination checks its own status on every visit. A manager opening another club as a player uses a separate session. Each tab retains its selected club on refresh.

Only the site owner can select an approved player under ניהול קבוצות → מנהלי הקבוצה and choose מינוי למנהל. The original signup browser retains a random device key. The server records its hash. Opening the club in that browser within seven days activates the appointment automatically. The מנהלים button also checks for a pending appointment. Saving the club name, badge or color updates the current page in place.

On another browser, after signing out, or without a saved signup key, open the correct club and choose מנהלים → בקשת חיבור למכשיר הזה. Enter the registered phone number and leave the request open. The owner opens the club’s מנהלי הקבוצה section and checks בקשות חיבור under the manager’s name. Compare the six characters on both devices with the manager before pressing אישור חיבור. The reference is for comparison only. Requests expire after 15 minutes and the site never sends an activation link. While the panel is open it checks for new requests every 15 seconds.

The owner sees the appointment and its session status separately. The previous manager session and its push subscriptions remain authorized until the replacement session is established. Enable notifications on the new browser after connecting. Revoking the appointment, blocking the player or changing their phone removes access. Apply `20261231050000_manager_continuity.sql` before publishing the device request interface.

The club-device Edge Function exchanges a one-time device proof for a Supabase Auth session. The gateway accepts a public client request with --no-verify-jwt because the player has no Auth session yet. Issuance checks the club, phone, approval, appointment and device proof before creating a session, and checks again before assigning it. The service role stays in the server function. The opaque .invalid Auth alias is internal to the service. Players do not supply email or receive mail. The site owner retains their existing login. Never log device proofs, recovery links or Auth response bodies.

Club managers can request single and recurring games. The owner opens בקשות למשחקים in the corresponding club to approve or reject each request. Everyone can see the shared weekly schedule with club names, times and fields of approved games. Private reservations and frozen clubs show only busy times. Match registration, private reports and management stay scoped to the selected club. Only the owner can move or release a slot.

The site owner receives a notification for each new request. Tapping לבדיקת הבקשה opens the correct club and highlights the request for a separate approval or rejection. Only the manager who submitted it receives the decision, provided their appointment and session are still active. לצפייה בהחלטה opens the result. The bell keeps the alert in the corresponding club even without device notifications.

Publish the updated `league-admin-push` handler and site before applying `20261231030000_club_field_alerts.sql`. Open the site once on each subscribed device to update the worker. The `yarka-field-request-alerts` job retries unclaimed dispatch tickets for up to ten minutes. Requests made before this migration have no verified requester and do not trigger a retroactive notification.

Only the site owner sees הגדרות מערכת and can read or change the selected club's system settings. Club managers retain הגדרות הקבוצה for the name, badge, color and invitations. Public booking forms use `club_booking_options()` to receive the field name, the list of team names and the guest booking flag for the current club. They have no direct access to `app_settings`.

The first five 2026123101 club migrations were applied together in filename order. The client info migration also handles browsers that prepend an SDK name to the header. The API header `x-client-info: yarka-club/2` selects club 2. Legacy requests default to club 1. RLS and non-bypass RPC ownership enforce scope, and background jobs use the parent game or player. Future business RPCs must enforce this same scope. New private snapshot data includes roles, invitations and task completions. Verify current appointments separately before restoring any historical permissions. `tests/clubs-isolation.sql` is a rollback-only rehearsal for the populated pre-club schema, appended to the combined migration transaction in place of its commit.

## Match operations

Open מרכז המשימות at the top of ניהול for outstanding approvals, substitute confirmations, lineups ready to draw, missing attendance, team assignments and unapproved reports. Each row links to the relevant section. The badge counts task groups and each row shows its own workload. The queue checks 30 days back and 35 days ahead, including older matches with pending reports. It refreshes once a minute while visible and on focus, reconnection or manual refresh.

Use סיום משימה to mark the whole current row complete for your manager account across devices. Find it under משימות שהסתיימו and select פתיחה מחדש to undo. Once the underlying work is resolved the row disappears from both lists. New or changed work can reopen the row even when the count is unchanged. The badge counts only open rows. Completion leaves approvals, reports, attendance, notifications and game progress unchanged.

Apply `20261227153000_task_completion.sql` after the round operations migration and before publishing the task buttons. Each personal marker is scoped to the selected club.

השלמת ניהול המשחק awards 20% each for opening, closing, the lineup or actual assignments, marking the roster, and finishing reviews. The final step requires the 24-hour reporting window to have expired, all roster attendance marked, every attendee assigned and all submitted eligible reports approved. Optional missing submissions do not block completion. Subsequent corrections can reopen tasks.

From kickoff, נוכחות → סמן שכולם הגיעו records only the unmarked starting roster in one transaction. Existing marks and waiting substitutes are preserved. If the roster changed, check the refreshed list before retrying. Individual corrections remain available. The manager-only מדד אמינות uses attendance among completed games with a recorded outcome. Roster withdrawals and manager removals are shown together and separately from the attendance percentage. It has no impact on ratings or team balance.

After the scheduled finish, open סיכום המשחק לוואטסאפ below the match to preview approved goals, assists, saves, leaders including ties, and team wins. The preview identifies partial data. The site rechecks the data before sharing or copying. The manager chooses a group and confirms sending in WhatsApp.

Under ניהול, open בחירת משחק to see dates from newest to oldest. Finished games turn light green at the scheduled end in Israel time. The default selects a live game, then a game still within its 24-hour reporting window, then the nearest upcoming date. A manually selected date and expanded groups survive a reload. Opening a booking or member alert expands the relevant group.

כל המשחקים והוספת משחק opens the overview, including creation, league-wide approvals, ratings and players. The overview starts with the two closest fixtures in descending order. Expand future dates above them or previous games below. Recurring settings are under משחקים קבועים.

The home card reads `league_next_match()` for the next active fixture, approved signup count and server time. Before opening, its link goes to game details and reminders. The counter caps the active roster at the game limit and shows the bench separately. League signup, ratings, profiles and court booking remain independent.

Choose a date and ניהול משחק at the top of the manager panel. The five sections keep registration, roster and substitutes, teams, attendance and reports scoped to this match. The first meter shows time elapsed since registration opened, reaching 100% when closed manually or at kickoff. Reopening returns to the scheduled timeline. The second meter counts direct signups as confirmed and waits for promoted substitutes to reconfirm. From kickoff it counts roster players marked present or absent, with substitute arrivals in the separate arrival total.

Managers receive a private alert at closing for unanswered promotions and another 15 minutes after kickoff for missing roster marks. Each alert type is recorded at most once per match and manager. The dashboard lists outstanding names. Waiting substitutes never count as missing. Apply the kickoff reporting migration before the attendance alerts migration and deploy the matching push handler.

Use the admin panel to edit a weekly series. Each series has a default local opening time on the day before a game. Each dated game has its own controls under ניהול המשחק. The WhatsApp action prepares a message with a direct link. The organizer chooses the group and confirms sending.

A daily database job extends a six-week schedule. Each new game defaults to three teams of up to six players. Under ניהול המשחק, select קבוצה רביעית and confirm to raise the limit to 24 for that date. This promotes up to six waiting players in signup order and sends the usual invitations. Switching back to 18 returns the later signups to the bench. Unlock a published lineup before changing the setting. Removing a player promotes the next substitute and invalidates a changed lineup.

The automatic draw keeps both team sizes and the counts of players strictly older than 35 within one player of each other. With four teams, 22 players split into 6, 6, 5 and 5. Five over 35 split into 2, 1, 1 and 1. Only known ages as of the match date count toward this rule. Within these constraints, the draw minimizes gaps in average age and skill. The manager sees the counts and a warning when a manual swap or an existing lineup falls outside that distribution. Published lineups are never redrawn automatically. A five-year age gap has the same weight as 0.2 rating stars. Missing ages are neutral for the draw and excluded from displayed averages. Foot preference does not affect the draw.

Players provide their full name, WhatsApp number, age in years and preferred foot. Returning players complete any missing fields once. A reported age increments on the anniversary of the report. For older records with only a birth year, the organizer sees an estimate based on the calendar year. Public lineups and team announcements omit ages, foot preferences and individual ratings. The roster on each pitch is sorted by name. The manager toolbar keeps the poll or saved teams available for sharing and shows rating completion across the active roster and bench.

Once each team can have at least one player, the manager can preview and share a draft before saving and locking a lineup. The draft is marked as subject to change. Registration stays open after sharing or saving.

When an extra starter joins a published lineup, the database adds the player to the smallest team and keeps the existing assignments and opening pair. Ties follow the published team order. The same rule applies when the manager adds players. Multiple arrivals are processed in registration order up to the match capacity. Further players go to the bench without changing the draw. A starter leaving or being replaced still moves the old draw to history for review. Apply `20270101231000_lineup_late_signup.sql` before publishing the updated match screen.

Under ניהול המשחק, open עריכת חלוקה to swap two players on different teams. ביטול החלפה reverses the last swap. Closing discards the draft. שמירת השינויים publishes the changes without drawing new teams or changing the opener, registration or bench order.

Each match retains up to ten previous published lineups. Open קבוצות → היסטוריית חלוקות to preview an older version or use שחזור החלוקה האחרונה for the latest one. אישור השחזור republishes the selected version and saves the displaced draw. A version with a different roster or team count is view-only. Concurrent edits are rejected. The migration imports the previous undo point when available. Recorded attendance assignments remain separate.

### Daily league data recovery

Apply the 20261227 migrations in filename order after the attendance alerts migration. The snapshots migration takes the first snapshot and schedules `yarka-private-snapshot` daily at 01:20 UTC via pg_cron. It keeps 30 days of snapshots in the same Supabase project. Check the latest capture in מרכז המשימות. A gap of more than 26 hours is flagged. New snapshots include 19 application tables including match scores. Earlier snapshots with 18 tables remain readable. Auth accounts, device tokens, admin permissions and schema definitions are outside its scope. Keep a separate off-project backup for project-wide loss.

Use a privileged database session to stage an older snapshot. The example verifies row counts and discards temporary tables without changing live data.

```sql
begin;
select id,saved_at from league_safety.snapshots order by saved_at desc;
select * from league_safety.stage((select max(id) from league_safety.snapshots));
select count(*) from pg_temp.restore_games;
rollback;
```

For recovery, select the snapshot ID taken before the incident and compare the relevant rows in the same transaction. Use the manager tools to restore a lineup when possible. Review foreign keys, trigger side effects and identity sequences before selectively restoring other rows. Replaying every table into the live schema can create duplicate alerts or trigger lineup changes.

Each new draw selects two different teams at random to play first. All three possible pairings have equal chances with three teams, as do all six with four. The preview, public card, WhatsApp text and image show the same opening match. Swapping players keeps the opening pair. ערבב מחדש draws again. Saving stores `opens_match: true` on those two teams in the existing lineup. Reopening a saved lineup never rerolls the pair. Older lineups without an opening draw stay unchanged.

The manager's balance panel, WhatsApp message with averages and team image use the same weighted team statistics. Each rated player contributes their weighted rating from `players_public()`, including manager votes at double weight and any approved performance bonus. Unrated players use the mean of rated players in the active lineup. Bench players are excluded. Each shared team score requires at least two rated teammates and the shared rating gap requires a score for every team. The ordinary WhatsApp link shares names only. Individual scores stay out of the saved lineup and team messages.

The manager can choose שיתוף תמונת הקבוצות before or after saving. The client draws a new PNG using names in alphabetical order, colored shirts, the match details, weighted team averages and the bench in queue order. Draft images are marked טיוטה. Both gaps are calculated by subtracting the lowest team mean from the highest at full precision, then rounding the difference to two decimals for ratings or one decimal for age. Individual and team ages remain private. The shared age gap requires known ages on match day for all active players and at least two players per team.

The preview is generated locally without profile photos, phone numbers, individual ages, individual ratings or database identifiers. Replacing the lineup or changing the visible data closes the old preview. On devices supporting file sharing, choose שיתוף התמונה and select WhatsApp in the system menu. Otherwise choose הורדת התמונה and attach the PNG manually. The site sends no message automatically.

Only the manager sees weighted team averages and their spread. The display calls gaps of up to 0.20 stars and 5 years high balance, then up to 0.40 stars and 10 years moderate balance. Larger gaps are flagged. Missing input is marked as partial. These labels do not affect the draw or manual swaps.

A new player without a rating receives the roster average for the calculation, or 3 if no one has been rated.

## Player cards and attendance

Open `/?profile=1` or הפרופיל שלי. An approved player uses the registered phone number for game signup, profile access and voting. The remember option keeps the phone number on that device. Phone lookup does not verify possession of the number. Anyone who knows it can access the player's card, edit outgoing votes and submit a match report. Approving a report requires a separate manager session.

Under שחקנים מועדפים, choose up to three approved teammates, then press שמירת העדפות. The same phone access applies to this list. It can be edited or cleared independently of match signup. The player directory, manager profile, public lineup and shares omit these selections.

Switch between כל שחקני הליגה and נרשמו למשחק הקרוב to filter the same three selections. The second list shows the player's nearest upcoming registration in Israel time. If they have none, it shows the league's next match. The date and kickoff appear above the list. Bench players are marked בספסל. Use רענון to reload the queue after a signup, withdrawal or promotion. Switching lists and refreshing preserve choices, including teammates outside the current match.

The ordinary draw is the reference for every new preview. A candidate must preserve balanced sizes, the over-35 distribution, the opening matchup and the active roster. It must not increase the original balance cost or widen the average age or rating gaps. The database uses preferences only among those candidates and returns the index of the best match. Each fulfilled selection counts once, so a mutual selection counts twice. A tie keeps the first draw among the tied candidates. If the lookup fails, the manager can still publish the original balanced draw. Preferences never change a rating or an existing lineup.

A player can change their profile photo and optional position. Position has no weight in the draw. The database restricts changes to the registered phone number and access to received averages to the allowlisted manager. In כרטיסי שחקנים, the manager can open a private WhatsApp draft addressed to the selected player's registered mobile number. The draft contains the weighted average and requires manual sending.

Use סימון נוכחות at kickoff or later to mark a registered player present or absent or clear the mark. Bench players can be marked present. Attendance is the fraction present among marked games. The cancellation rate divides withdrawals by marked games plus withdrawals. Declines, unmarked games and unused bench places do not count as absences. Rejoining supersedes a withdrawal. Withdrawals are tracked from the migration onward.

## Match reports

Open הפרופיל שלי → פתוח לדיווח → דיווח נתוני משחק. Registered players, including substitutes who played, may submit or edit one report per match. Saving an eligible report marks an unmarked player present in the same transaction. A manager's explicit absence blocks the report. Enter goals, assists, saves and wins, each from 0 through 99. All players can enter saves.

The player window opens at the scheduled kickoff in Israel and closes exactly 24 elapsed hours after the scheduled end. For example, a Wednesday match from 20:00 to 22:00 opens for reporting at 20:00 and normally closes Thursday at 22:00. The server enforces both boundaries on every submission, including edits. Legacy fixtures without an end time use midnight at the end of the match date. The profile displays the deadline in Israel time and refreshes at kickoff.

After the cutoff, pending and approved reports remain visible. The manager can still approve or correct them. Career totals and rating bonuses continue to include eligible approved reports.

Under משחקים → דיווחי משחק לאישור, managers can approve a specific revision or review and correct the data in the player profile. An edit by the player requires fresh approval. Stale approvals fail. Removing a present attendance mark invalidates approval. Raw data stays behind the existing phone or manager checks, with direct database access revoked for application users.

The review groups present players by match and the team they played for. Attendance initially uses the published lineup. Choose a team for each substitute under ללא שיוך, or change a player's team using the selector beside their name. This leaves the published draw intact. A player can report before assignment, but approval requires a team. Changing the team reopens that player's report for review, even after the reporting window closes.

Saving an edit, publishing another draw, or restoring a prior version updates automatic assignments in the same transaction. Removing the draw alone leaves attendance intact. A replacement draw without a previously assigned starter moves that player into ללא שיוך. A manual exception stays with the player until the manager selects the published side again or resets attendance. A changed team reopens only that player's report for review, preserving all four entered values. The manager's report list, match progress and open summary reload after a saved change.

The manager sees the lowest reported win count and any differences immediately. As soon as a team has an approved report, its lowest **approved** win count applies to every present teammate, including assigned substitutes and players with pending or missing reports. An explicit zero counts. A missing report supplies no number to the comparison. The editor retains the player's original entry, so corrections, reassignment and changes in attendance recalculate the result automatically. Only approved personal reports contribute goals, assists or saves. Team credits never create a report or require a second approval.

### Automatic report checks

Open ניהול → ניהול משחק → דיווחים. Player reports alone are enough to run the checks. The manager sees partial data, discrepancies and unusual numbers for the actual teams. Review and profile approval both check fresh data, show warnings before saving and reject stale approvals. A flag cannot establish which report is wrong. The checks never modify a report, withhold team credit or post warnings to WhatsApp.

* Count one winning team per round, including shootouts. Exclude shootout kicks from goals, assists and saves. With a report from each team, the sum of the lowest submitted win counts estimates the number of rounds N. Missing submissions supply no value. Credit still uses approved wins.
* At most two goals for the winner and one for the loser give a maximum of 3N goals overall. A team with W wins can score at most N + W. If the winner stays and the loser sits out at least one round, the team can play at most W + ceil((N − W) / 2) rounds. Add W to that number for a tighter advisory goal limit.
* When the roster and reports are complete, check that each goal has at most one assist and that nobody assisted their own goals. When teammates also agree on wins, at most floor(team goals / 2) wins could have ended early for each team. Every remaining win required seven minutes. Compare that minimum duration to elapsed scheduled time.
* Starting with five earlier approved reports, flag a value at least triple the historical mean and at least three above it (six for saves). These are review prompts only.

The collapsed תיעוד משחקונים ידני section is optional. A 1–0 after seven minutes counts as a win and a 0–0 or 1–1 needs a shootout winner. The winner stays on. Only finalizing a complete sheet after the scheduled finish overrides win credit and supplies team goals for the summary. Reopening it restores the minimum approved wins. Personal goals, assists and saves still require approval.

Deploy `20261227140000_rounds.sql`, `20261227141000_report_audit.sql` and `20261227142000_round_operations.sql` in that order after the snapshots migration and before updating the website.

Each credited match contributes once to the player's history, totals and bonus average, even if a personal report is approved later. The match bonus is the lesser of 0.10 and `0.02 × (goals + assists) + 0.005 × saves + 0.01 × wins`. The mean of those bonuses is added once to a rated player's weighted vote average, with the result capped at 5. The vote count stays unchanged. Unrated players retain the draw's neutral fallback. Manager-only profile scores, draws and team averages use this adjusted value. The separate player ranking table for WhatsApp continues to show peer votes only.

## Registration reminders

Players can subscribe from the game link before the scheduled registration opening, even before signing in. Reminders belong to that browser and game. The database checks the current opening time every minute and the worker rechecks eligibility at dispatch. A notification links to the game and never registers the player. Devices and manager notifications can share a service worker subscription. Each game opt-in is independently removable.

Before registration opens, הוספה ליומן בטלפון downloads a 15-minute iCalendar event starting at the opening instant, with a display alarm at that time and a link to the game. יומן Google opens a calendar draft. Save the event and check the reminder settings in your calendar app. Calendar copies do not sync with later edits. Replace the saved event if the organizer reschedules the opening.

## Post-match report reminders

Choose תזכורת לדיווח בסיום המשחק on the signed-in player's profile or a joined match card. This is a separate opt-in for all games on this browser. ביטול תזכורות לדיווח removes it, and switching players disconnects the previous player's reporting subscription. Other notifications on the device remain independent.

The scheduler checks once a minute from the scheduled end in Israel until reporting closes. Eligibility requires a subscription created before the finish and a roster place without an absence, or attendance marked present for a substitute. Any submitted report, including a pending one, suppresses the reminder. Cancelled or paused games are excluded. Each browser can claim one reminder per game. The notification contains the game ID and opens the corresponding form after player identification. Opening the link leaves attendance and statistics untouched.

Deploy the updated `league-admin-push` handler. Apply `20261231003000_lineup_report_sync.sql` and `20261231004000_report_reminders.sql` after the task completion migration, then publish the website and worker. The private subscription and dispatch tables are excluded from league snapshots.

## Bench promotions

On a game page, a waiting player can choose עדכנו אותי כשיתפנה מקום for that device and match. When the player moves into the active roster, the page offers אישור הגעה or ויתור על המקום. The spot is held until an explicit response or removal. Declining frees the spot for the next waiting player, even after public registration closes. Accepting is separate from the manager's attendance record. An old offer cannot remove a new signup.

The manager inbox opens the relevant match. נכנסו מהספסל lists the players who moved up and their confirmation status. הודעה בוואטסאפ prepares a private message to the pending player's phone. The manager reviews and sends it. Push links open a page for review and never answer on behalf of a player.

Deploy the updated league-admin-push handler and apply `20261222130000_bench_promotions.sql` before publishing the new UI. The migration records the existing waiting list without sending notices. Subsequent queue changes create private offers and enqueue push notifications immediately. The `yarka-bench-promotions` job retries unclaimed tickets for up to ten minutes. This retry window does not limit the time to answer. The server accepts a pending answer until the end of the game, unless the game is unavailable or the signup has changed.

## Ratings

Share `/?ratings=1` or choose דירוג שחקנים on the home page. The directory lists every other approved league player, independently of game attendance. Each saved score applies across games. Players can search by name and filter for outstanding or previous ratings. New players complete a single league profile and need approval before voting.

Open מעקב דירוגים in the admin panel to share the public link via WhatsApp or copy it. The report shows given and received ratings, with the names still missing for each person. Only the site owner and active managers of the selected club can read `admin_rating_progress()`. The report counts current approved peers, excludes separate manager votes, and returns no scores or phone numbers.

Under דירוג, open טבלת דירוגים לשיתוף בוואטסאפ to preview the group message. The manager-only `admin_peer_rating_table()` includes every approved player, ordered by average with unrated players at the end. It averages only votes from other approved players. The draft contains names and averages out of five or טרם דורג. The manager can copy the table or open WhatsApp, choose the group and confirm. Long drafts can be shared in parts.

Players and managers choose 1 to 5 stars in half-star steps. An approved player's vote has weight 1. A vote saved from the manager's דירוג tab has weight 2. Each voter can update one score per target in that role. Votes from an unverified phone cannot acquire manager privileges. The original player votes remain ordinary votes.

The database uses the full weighted mean plus the approved performance bonus for the draw. Only display values are rounded to two decimal places. The number of votes counts submissions independently of their weight. Supabase authorizes manager votes against the active club role. The original `league_rating_admins` directory retains historical foreign keys. Newly created login accounts have no automatic voting privileges as a manager.

## Manager notifications

The bell is available on every screen while signed in as the manager. New player and member accounts, pending court requests, game signups and withdrawals generate inbox items. The inbox loads the last 60 entries, refreshes via Realtime and resynchronizes every 30 seconds while the page is visible. Opening a notification marks it as read and focuses the relevant card.

For each live game, managers receive a separate event for every entry and exit, including on the bench and when a manager changes the signup list. A repeated response leaves the list unchanged and generates no new event. A cancellation that brings a substitute into the roster produces one combined alert. It shows both names inside the manager screen and links to the WhatsApp draft while the substitute's answer is pending. If they decline, the original cancellation remains in the inbox and the next change is reported separately.

Deploy the updated `league-admin-push` handler and website before applying `20261222190000_signup_activity.sql`. No past activity is replayed. The `yarka-admin-signup-activity` job retries unclaimed tickets for up to ten minutes. Opening the manager screen once updates the notification wording on already enrolled browsers.

The database job `yarka-admin-openings` checks scheduled registration openings once per minute. Each eligible manager gets one inbox item per opening. When a game moves to a new future opening time, it is scheduled again. Previously open games are skipped at deployment. The alert opens the exact game, checks its current availability, and offers שליחה לקבוצה בוואטסאפ. The organizer selects the group and sends manually using regular WhatsApp. There is no automated WhatsApp delivery.

Device notifications require a one-time opt-in from the bell on each device. Explicit logout disconnects that device. For field requests and decisions, the club name, date or weekly day and time range can appear on the lock screen. The worker also receives the club ID for routing. Player names, phone numbers and free-form request text stay out of these notifications. The site works without browser notification permission.

The Supabase function `league-admin-push` receives single-use, short-lived database dispatch tokens from pg_net. Deploy just this function using `supabase functions deploy league-admin-push --no-verify-jwt --use-api`. The function validates the dispatch token using a service-only RPC. Store `LEAGUE_PUSH_PUBLIC` and `LEAGUE_PUSH_PRIVATE` as Edge Function secrets. The former must match the public application key returned by `admin_push_key()`. Never put the signing key in a client asset.

### Checking a manager device

Open `/?pushTest=1` on the target device and sign in. Press the blue button to verify the active service worker, register the current browser and schedule a single test on that subscription. The manager can then close the tab while staying signed in. The database checks for due requests every minute. The device test records push service acceptance separately from a browser acknowledgment of `showNotification`. Acknowledgment does not establish whether a banner was visible or the user read the message. The button on the test alert opens a draft with no recipient and leaves signups unchanged.

## Development

Use Node 24 from the repository root.

```sh
npm install --prefix tests
npx --prefix tests playwright install chromium
node --test "tests/*.cjs"
deno test --allow-env=ECE_KEYLOG tests/league-admin-push.test.ts tests/club-device.test.ts
```

An installed browser can also be used by setting CHROME_PATH to its executable. The database tests create their own in-memory PostgreSQL fixtures. The browser tests intercept requests to keep synthetic activity local.

`tests/multi-club-players.sql` exercises two synthetic clubs against the current schema in a single rollback-only transaction. `tests/clubs-isolation.sql` is a historical rehearsal for the original club migration, before device appointments and multi-club registration.

The SQL migrations extend the existing league schema. They do not initialize a blank Supabase project. The December migrations were applied directly as SQL. Do not replay them on the live project. Store credentials outside Git and keep admin session storage separate from remembered phone numbers.
