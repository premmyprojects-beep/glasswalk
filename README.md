# Glasswalk
Walking directions, reminders, landmarks and a daily briefing, spoken through Bluetooth glasses. A web app for iPhone. No accounts, keys or fees.

- `site/`: the app. `engine.js` is navigation, `app.js` is everything on screen.
- `scripts/fetch-news.mjs`: collects trending and top stories for Canada, the US and Nigeria.
- `.github/workflows/pages.yml`: publishes the app to GitHub Pages and refreshes the news every three hours. Needs a public repository on a free account, with Settings, Pages, Source set to "GitHub Actions". GitHub may pause the schedule after 60 days without a commit; the Actions tab turns it back on.
- Tests: `node --test`, and `python3 test/browser.py <screenshot folder> <chromium path>`.
