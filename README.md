# t19-watch

The outside watcher for the T19 monitor. It runs on GitHub's machines,
not Vercel's, so a Vercel problem cannot silence it.

- `watch.yml` — every 5 minutes: probes every site and reports to T19;
  fails (and GitHub emails you) if the T19 monitor has stopped running.
- `journeys.yml` — every 15 minutes: runs the user journeys that are due.

Keep this repository **public**: public repositories get unlimited free
Actions minutes, and nothing secret lives in the code. The logs say how
many sites answered, never which.

There is **no key to set**. Each run asks GitHub for a token naming this
repository and branch, and T19 checks it. Secrets are only needed for
browser journeys that log in, referenced as `{{secret:NAME}}`
(Settings → Secrets and variables → Actions).

When the T19 Monitor stops, the watch run opens an issue titled
"T19 Monitor needs attention", mentioning you; it closes itself on the
next clean run. Turn on notifications for this repo's issues in the
GitHub mobile app and the alarm reaches your phone.

GitHub pauses scheduled workflows in a public repository after 60 days
with no commits. The T19 monitor notices when this watcher goes quiet,
alerts you, and (if its GitHub token may) switches the workflows back on.
