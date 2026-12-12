# AMC Trainer implementation status

## Repository baseline

The app uses React, Vite, hash routing, and KaTeX. The existing archive bundles problem metadata and statements. Supabase manages authentication, grades from a private answer table, and provides solutions after an answer. Practice already supports filtering, remembered problem selection, keyboard controls, and Glicko ratings. Accounts, profiles, leaderboards, and asynchronous challenges are also present.

The archive README describes its AoPS source and attribution. Permissions for reuse of the archive in the expanded product remain to be established. The new bank accepts original content and has an independent publication workflow.

## Learning-first plan

The product specification guides the long-term roadmap. The current priority is an AMC-focused learning loop built on the existing React, KaTeX, Supabase, and taxonomy code. The Cloud proxy returned HTTP 403 for the official AoPS material, and the shared browser could not load its access requirements. The workflow audit therefore uses the supplied specification and its descriptions of topic focus, difficulty preferences, mastery, and review. Direct comparison with the live Alcumus workflow is still pending. [Alcumus handbook](https://artofproblemsolving.com/school/handbook/current/alcumus) · [AoPS adaptive learning article](https://classic.artofproblemsolving.com/blog/articles/alcumus-a-peek-under-the-hood-of-our-adaptive-learning-tool)

| Order | Existing behavior | Next deliverable and acceptance check |
| --- | --- | --- |
| 1. Practice | The archive has one-question presentation, math rendering, and Glicko recommendations. The original bank has published versions and server-graded attempts. | Finish the original learning loop with a two-try cap, explicit solution lock, progressive hints, selectable AMC track and topic, and a session that resumes after reload. Verify with two learner identities, repeated requests, and a browser flow. |
| 2. Curriculum and goals | The shared taxonomy contains subjects and subtopics. Filtering gives students a starting focus. | Add a Topics screen and prerequisite graph. Offer a selected topic, a structured path, or a recommendation. Test graph cycles, contest eligibility, and the ability to override suggestions. |
| 3. Adaptive selection and mastery | The archive has global and major-topic Glicko ratings. The original bank has editorial difficulty bands and first-answer history. | Add per-skill ability updates from eligible first attempts. Choose from unseen authorized questions using the selected challenge preference. Show readiness, evidence, and mastery milestones. Test bounds, exactly-once updates, sparse content, and difficulty movement in simulation. |
| 4. History, review, and progression | Profile pages show archive ratings and activity. Original sessions now retain attempts and outcomes. | Add private history, a mistake notebook, spaced review, and recommendations that use mastery and prerequisites. Test review scheduling, distinct-family transfer, and agreement between progress totals and source attempts. |
| 5. Extended content and exam training | The original-content operator workflow and archive metadata are available. | Grow the human-reviewed original bank, record permissions for additional content, and add mock exams with server-owned deadlines and validated scoring. |

Existing community features remain available outside the focused learning view. Multiplayer, social expansion, and cosmetic progression follow the learning milestones.

## M1 first slice — original content

- The Problem Bank lists one published version per original problem. Readers can filter by AMC track, page through results, and open a problem directly. Each version has a stable problem and family ID, primary topic, five ordered choices with stable IDs, and an editorial difficulty from 1 to 5.
- The JSON importer validates a whole file, reports errors by row, and can generate a transaction that stages drafts and private answer records. The transaction rolls back on a duplicate ID and version.
- A database operator publishes a specific draft after editorial review. Publication records the reviewer, authorization evidence, and time. Publishing a newer version retires the prior version. Submit corrections as new drafts to preserve the history.
- Learner roles can read only the public fields of published versions. Answers, solutions, and editorial provenance are held in a private table. The repository's four AI-assisted examples are development fixtures because their keys are visible in the source tree. Keep release drafts in private storage.

### Work with drafts

Apply the Supabase migrations to a development project, then point Vite at it with the variables documented in the README. Use the [starter drafts](../supabase/seed/original-problems.json) as the JSON format reference. Each statement and solution is a series of text and math segments. Choices are KaTeX expressions. The importer accepts the subtopics from the existing taxonomy.

Titles such as `Bronze_2017_Contest_2_Problem_2` display as **Bronze 2017 · Contest 2 · Problem 2**. With this format, you can omit `problem_id` and `family_id`. The importer generates `bronze-2017-contest-2-problem-2` and uses it as the default family. Supply the same explicit `family_id` for related variants.

From the repository root, run a dry run:

```sh
npx tsx scripts/import-original-problems.ts supabase/seed/original-problems.json
```

To stage the validated drafts, use an operator connection in a development database. Treat the generated SQL as private because it contains answer and solution data.

```sh
(
  set -e
  umask 077
  draft_sql=$(mktemp)
  trap 'rm -f "$draft_sql"' EXIT
  npx tsx scripts/import-original-problems.ts supabase/seed/original-problems.json --sql > "$draft_sql"
  psql "$SUPABASE_DB_URL" -X -f "$draft_sql"
)
```

Review mathematical correctness, ambiguity, originality, difficulty, and the authorization to publish. A database operator can publish a reviewed draft with the following function. Substitute the real reviewer identity and authorization record. The last argument explicitly permits a development fixture. Supply it only in a development database and omit it for release drafts.

```sql
select private.publish_original_problem(
  'two-shed-locks', 1, 'editor-id', 'local testing', true
);
```

### Verification

Disposable PostgreSQL checks covered draft visibility, publishing permissions, version replacement, and whole-file rollback. Chromium used a local read adapter backed by that database to check filtering, pagination, math, reload, and a 375 px viewport.

## M2 practice sessions and two-try grading

- Anyone can answer archive and original Problem Bank questions and view worked solutions. Verified email accounts save private attempt history. Signed-out practice leaves no history, ratings, streaks, bookmarks, or challenge results. A temporary database ticket records only a question's try count and lock state to enforce the same limits. The browser discards it on leaving the question or reloading, and the database expires it after two hours.
- Reloading restores the latest attempt for the active account and version. Retransmitting the same submission or submitting from a stale tab does not add an extra attempt.
- Each question allows two tries. A correct first answer, the second answer, or an explicit solution reveal closes the question. Database checks enforce the same limits across tabs and after reload.
- The original bank can offer up to three editorial hints between the two tries. Hints are fetched individually in order. A correct second try can record hint use separately.
- **Practice this set** in the Problem Bank starts a saved session of up to five unseen published original problems filtered by AMC track and subtopic. Supabase persists the question versions, current position, and final totals. Recent sessions require a completed question before moving forward. The summary distinguishes solves on each try, misses, and unfinished questions. Earlier skip outcomes remain visible in historical summaries.
- Practice, Challenges, Daily Problem, and Leaderboard are directly accessible from the header. The sun or moon switches themes, and one Menu contains secondary pages. Practice settings collapse below the current archive question, and filter changes apply to the next question.
- A database trigger rejects new accounts without email and a second guard checks the persisted verification status before saving attempts, bookmarks, sessions, and related progress. Existing guest accounts retain their data and can verify an email to resume.
- Archive questions use the same two-try cap and record solution access through their existing solution endpoint. Historical misses with a stored solution are conservatively locked because the old interface automatically opened solutions after a miss.

Run the SQL regression suites as the database operator against a disposable migrated development database. The suites roll back their fixtures.

```sh
psql "$SUPABASE_DB_URL" -X -f tests/original-practice.sql
psql "$SUPABASE_DB_URL" -X -f tests/archive-practice.sql
psql "$SUPABASE_DB_URL" -X -f tests/email-progress.sql
psql "$SUPABASE_DB_URL" -X -f tests/live-challenges.sql
psql "$SUPABASE_DB_URL" -X -f tests/administration.sql
```

All 55 Vitest tests, lint, and the production build passed. The SQL suites covered the release migration, verified-email requirements, ticket expiration, two-try and solution limits, and enforced question completion using disposable PostgreSQL. Chromium checked the top bar at widths from 320 to 1024 pixels, the theme switch, collapsible settings, guest archive and original problem solving, and verified progress across reloads. The Pages workflow applies the hosted Supabase migrations before publishing.

## Administration

- Menu → Admin opens the administration page for verified accounts with a private role tied to their Supabase Auth ID. The hosted release resolves the initial owner once. Only a database operator can assign roles. Re-registering the same email does not inherit access.
- Administrators can preview an archive question and replace today's daily problem. The database checks the Eastern date, prior selection and answer key. Earned streak credit is preserved.
- Account search accepts a username prefix or exact email and returns up to 25 profiles without exposing addresses. Removal requires a matching ID and username, protects administrators, and grants temporary storage cleanup access to the selected avatar folder. The database records admin actions in a private audit table.
- Browser tests used disposable users and a local storage adapter. The SQL suite checks role enforcement, revoked access, daily changes, stale writes, protected accounts, avatar permissions and deletion retries.

## Live AMC challenges

The Challenges tab supports timed AMC games. The current AoPS site returned HTTP 403 during research. A January 2021 snapshot documented controls for players, problem count, timing, scoring, rated play, spectators and passwords, plus joining, rejoining and spectating. The AMC version uses its own layout, game rules and implementation. [Historical reference](https://github.com/andrewboldi/ftw/tree/12777ef49520cd63d9a2ff022f933bb61cf39d8f/new)

- Verified players can find a casual duel, configure a 2–6 player game, join a listed game, enter a code, or use a shared link. Hosts can enable spectators. Protected rooms require a password for both playing and watching. Only a bcrypt hash is stored. The earlier asynchronous links still open shared practice sets.
- Open games match identical settings, initially within 150 Elo. Candidates closest to 75 points above the searching player take priority. The range increases to 300 after 30 seconds. The waiting room expires after 20 minutes or 90 seconds without the host. Joining manually requires a free seat.
- Once all players are ready, the server sets the same 3-second countdown, AMC problem order and round deadlines for everyone. Each player gets one final answer per round. The highest correct count wins. In speed mode, 100 points per correct answer plus up to 20 points for time remaining break ties. The game can end in a draw.
- Live play has a separate Elo ledger starting at 1000. Rated open duels unlock after 10 practice solves. The expected result is `E = 1 / (1 + 10^((opponent − player) / 400))`. The two players gain and lose the same rounded `K × (result − E)`, using 1, 0.5 or 0 for a win, draw or loss. K is 32 during either player's first ten rated matches and 20 afterward. Password games, groups and cancelled games are casual. Archive practice retains its Glicko-1 updates for the first answer.
- The Supabase RPC serializes round and rating changes using database locks. Clients poll during games at one-second intervals and restore the current server snapshot on reconnect. Scheduled deadline checks finish abandoned games. The browser receives the current problem only after the round starts and sees each player's aggregate results after resolution.
- Disposable SQL tests cover password and spectator access, eligibility, pairing preferences, widening, group scoring, late and duplicate answers, and Elo settlement. Two local Chromium profiles completed the same rated game, including a reload after submitting, and also exercised a password room. Live production load, latency and moderation testing remain outstanding.

### Remaining roadmap

| Milestone | Current status and direction |
| --- | --- |
| M0 Audit | Baseline above. Existing tests cover parsing, filters, and Glicko math. |
| M1 Core content | Original catalog, version storage, draft importer, and operator publication are implemented. An editorial UI and prerequisite graph remain. |
| M2 Practice | Signed-out solving, account-based progress, original topic sessions, summaries, progressive hints, and enforced completion with up to two tries are implemented. A human-reviewed release bank remains. |
| M3 Adaptation | Existing Glicko recommendations and profile stats are available. Add independent skill evidence, explainable selection, mastery, and scheduled review. |
| M4 Contest training | Add exam attempts, deadlines, blank scoring, and reports using approved content. |
| M5 Progression | Extend existing badges with server-owned XP, titles, and ownership checks. |
| M6 Friends | Extend existing follows and challenges with mutual consent, blocking, and privacy controls. |
| M7–M9 Arena | Live casual rooms and rated duels are implemented. WebSocket delivery, moderation controls, wider fairness testing and additional formats remain. |
