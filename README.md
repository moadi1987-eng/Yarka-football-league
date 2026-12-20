# YARKA LEAGUE

A Hebrew, right-to-left site for court reservations and futsal attendance. Vercel serves the static app. Supabase stores bookings, recurring games, responses and ratings.

## Match operations

Use the admin panel to edit a weekly series. Each series has a default local opening time on the day before a game. Each dated game has its own controls under ניהול המשחק. The WhatsApp action prepares a message with a direct link. The organizer chooses the group and confirms sending.

A daily database job extends a six-week schedule. The first 18 approved players to confirm form the active roster. Further confirmations go to the bench in order. Removing a player promotes the next substitute and invalidates a changed lineup. Three teams are balanced by ratings, age and team size. The draw minimizes gaps in average age and skill independently. A five-year age gap has the same weight as 0.2 rating stars. Missing ages are neutral for the draw and excluded from displayed averages. Foot preference does not affect the draw.

Players provide their full name, WhatsApp number, age in years and preferred foot. Returning players complete any missing fields once. A reported age increments on the anniversary of the report. For older records with only a birth year, the organizer sees an estimate based on the calendar year. Public lineups and WhatsApp messages omit ages, foot preferences and ratings.

A new player without a rating receives the roster average for the calculation, or 3 if no one has been rated.

## Player cards and attendance

Open `/?profile=1` or הפרופיל שלי. A phone number is sufficient for the existing match signup flow. To view a private card or change votes, an approved player verifies a device with a code from the manager. The manager opens כרטיסי שחקנים and chooses a player. A new code supersedes previous unredeemed codes, expires in 24 hours and allows five attempts. The private WhatsApp link opens a draft addressed to that player. No SMS provider is required.

The device stores an opaque session token for up to a year, subject to the remember preference. The database stores a hash. Switching players clears the device and a manager changing the phone number or blocking the player revokes their sessions. A JPEG thumbnail and optional position belong to the profile. Position has no weight in the draw. Only the manager can change the phone number or view the received mean and prepare a private WhatsApp draft containing that mean.

Use סימון נוכחות at kickoff or later to mark a registered player present or absent or clear the mark. Bench players can be marked present. Attendance is the fraction present among marked games. The cancellation rate divides withdrawals by marked games plus withdrawals. Declines, unmarked games and unused bench places do not count as absences. Rejoining supersedes a withdrawal. Withdrawals are tracked from the migration onward.

## Registration reminders

Players can subscribe from the game link before the scheduled registration opening, even before signing in. Reminders belong to that browser and game. The database checks the current opening time every minute and the worker rechecks eligibility at dispatch. A notification links to the game and never registers the player. Devices and manager notifications can share a service worker subscription. Each game opt-in is independently removable.

## Ratings

Share `/?ratings=1` or choose דירוג שחקנים on the home page. The directory lists every other approved league player, independently of game attendance. Each saved score applies across games. Players can search by name and filter for outstanding or previous ratings. New players complete a single league profile and need approval before voting.

Open מעקב דירוגים in the admin panel to share the public link via WhatsApp or copy it. The report shows given and received ratings, with the names still missing for each person. Only an authenticated account in `league_rating_admins` can read `admin_rating_progress()`. The report counts current approved peers, excludes separate manager votes, and returns no scores or phone numbers.

Players and managers choose 1 to 5 stars in half-star steps. An approved player's vote has weight 1. A vote saved from the manager's דירוג tab has weight 2. Each voter can update one score per target in that role. Votes from an unverified phone cannot acquire manager privileges. The original player votes remain ordinary votes.

The database uses the full weighted mean for the draw. Only display values are rounded to two decimal places. The number of votes counts submissions independently of their weight. Supabase authorizes manager votes against the initial confirmed manager account in `league_rating_admins`. Newly created login accounts have no automatic voting privileges as a manager.

## Manager notifications

The bell is available on every screen while signed in as the manager. New player and member accounts, pending court requests and new game attendance generate inbox items. Automatically scheduled bookings and status updates do not. The inbox loads the last 60 entries, refreshes via Realtime and resynchronizes every 30 seconds while the page is visible. Opening a notification marks it as read and focuses the relevant card.

Device notifications require a one-time opt-in from the bell on each device. Explicit logout disconnects that device. Push payloads contain only the event type and notification ID. Names are fetched inside the authenticated site. The site works without browser notification permission.

The Supabase function `league-admin-push` receives single-use, short-lived database dispatch tokens from pg_net. Deploy just this function using `supabase functions deploy league-admin-push --no-verify-jwt --use-api`. The function validates the dispatch token using a service-only RPC. Store `LEAGUE_PUSH_PUBLIC` and `LEAGUE_PUSH_PRIVATE` as Edge Function secrets. The former must match the public application key returned by `admin_push_key()`. Never put the signing key in a client asset.

## Development

Use Node 24 from the repository root.

```sh
npm install --prefix tests
npx --prefix tests playwright install chromium
node --test "tests/*.cjs"
deno test --allow-env=ECE_KEYLOG tests/league-admin-push.test.ts
```

An installed browser can also be used by setting CHROME_PATH to its executable. The database tests create their own in-memory PostgreSQL fixtures. The browser tests intercept requests to keep synthetic activity local.

The SQL migrations extend the existing league schema. They do not initialize a blank Supabase project. The December migrations were applied directly as SQL. Do not replay them on the live project. Store credentials outside Git and keep admin session storage separate from remembered phone numbers.
