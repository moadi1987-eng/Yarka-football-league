# Yarka football league

A Hebrew, right-to-left site for court reservations and futsal attendance. Vercel serves the static app. Supabase stores bookings, recurring games, responses and ratings.

## Match operations

Use the admin panel to edit a weekly series. Each series has a default local opening time on the day before a game. Each dated game has its own controls under ניהול המשחק. The WhatsApp action prepares a message with a direct link. The organizer chooses the group and confirms sending.

A daily database job extends a six-week schedule. The first 18 approved players to confirm form the active roster. Further confirmations go to the bench in order. Removing a player promotes the next substitute and invalidates a changed lineup. Three teams are balanced by ratings and team size. A new player without a rating receives the roster average for the calculation, or 3 if no one has been rated.

## Development

Use Node 24 from the repository root.

```sh
npm install --prefix tests
npx --prefix tests playwright install chromium
node --test "tests/*.cjs"
```

An installed browser can also be used by setting CHROME_PATH to its executable. The database tests create their own in-memory PostgreSQL fixtures. The browser tests intercept requests to keep synthetic activity local.

The SQL migrations extend the existing league schema. They do not initialize a blank Supabase project. The two December migrations were applied directly as SQL. Do not replay them on the live project. Store credentials outside Git and keep admin session storage separate from remembered phone numbers.
