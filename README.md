# Stash

Personal trackers (games, boss checklists, anime, interviews) as a static site.

- Pages use `localStorage` as before. `sync.js` mirrors each page's keys to a private data repo through the GitHub API.
- No data lives in this repo. Opening the site without the token shows empty pages and a lock screen.
- `tools/migrate.html` is a one-time tool: open it from disk to upload what a browser saved from the old local pages.
