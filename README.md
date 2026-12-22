<p align="center"><img src="assets/cover.jpg" alt="Greenlight cover: a blueprint of a web page pulled apart into layers and marked in red pen, beside a traffic signal with its green lamp lit" width="100%"></p>

# Greenlight

**Is this website ready to launch?** Greenlight tests it and gives you one answer: **GO**, **GO WITH CONDITIONS** or **NO-GO**. You get screenshots of what is wrong, how to fix it, and a report you can hand to a client.

It is a plugin for [Claude Code](https://claude.com/claude-code). It also works as a plain command, with no AI.

```
/greenlight:audit https://your-site.com
```

## Install

In Claude Code:

```
/plugin marketplace add pharo97/greenlight
/plugin install greenlight@greenlight
```

You need [Node.js](https://nodejs.org) 22.19 or newer. On your first audit, Claude asks before it downloads the test browser and libraries (a few hundred MB).

## What it checks

| Area | Examples |
|---|---|
| **How it works** | Dead links, failing requests, script crashes, buttons that do nothing, forms that lose what you typed |
| **Accessibility** | WCAG 2.2 AA rules with axe-core, keyboard traps, invisible focus, contrast in light and dark mode |
| **Speed** | Lighthouse on a simulated phone: how soon the main content shows, how much the page jumps, how long it freezes |
| **Security basics** | Certificate, https, protective headers, cookies, a public `.env` or `.git` |
| **Layout** | Four screen sizes, sideways scrolling, broken images, and an agent that looks at every screenshot |

It also notes search engine problems, such as a live site that tells Google to stay away.

## How it works

```mermaid
flowchart LR
    A["Scan<br/>five areas, no AI"] --> B["Explorer<br/>uses the site like a visitor"]
    A --> C["Reviewer<br/>looks at every screen"]
    B --> D["Verifier<br/>tries to prove the<br/>serious findings wrong"]
    C --> D
    D --> E["Report<br/>GO or NO-GO"]
```

Scripts do everything that has a right answer, so those checks run the same way each time and cost no tokens. Agents do what needs judgement. Then a separate agent tries to knock down every critical and major finding before you see it.

**It does not hand out easy passes.** If an area could not be tested, the answer is never GO. If a bot wall blocks the site, Greenlight stops instead of grading the wall.

## The report

<p align="center"><img src="docs/report.jpg" alt="A Greenlight report: a NO-GO verdict with a signal, counts for five areas, a plain English summary and a list of what to fix first" width="720"></p>

That sample is from the buggy test site in this repo. Each run writes `report.html` (one file, opens offline), `report.pdf`, `report.md` for GitHub issues and `report.json` for your own tools. Add your name and logo with `--brand` and `--logo`.

Fixed things? `/greenlight:retest https://your-site.com` shows what is fixed, what is still broken and what is new.

## Safe by default

- **It does not send your forms.** While agents explore, requests that could change something are blocked in the browser. Nothing is submitted unless you say yes to that form.
- **It skips risky links**, such as sign out, delete and add to cart.
- **It never stores a secret it finds.** If your `.env` is public, the report says so and leaves the contents out.
- **Reports stay out of git**, because they list a site's weak spots.
- **Only test sites you own or have permission to test.** Opening pages does count as visits, so analytics may record them.

## Use it without Claude

```bash
git clone https://github.com/pharo97/greenlight && cd greenlight
npm ci && npx playwright install chromium
node bin/greenlight.mjs audit https://your-site.com
```

In CI, make the build fail when the site is not ready:

```bash
node bin/greenlight.mjs audit https://staging.your-site.com --fail-on no-go
```

`--fail-on` takes `critical`, `major`, `no-go` or `incomplete`. For every option, run `node bin/greenlight.mjs --help`.

## How the call is made

| Call | When |
|---|---|
| **NO-GO** | Any critical problem, or more than three major ones |
| **INCOMPLETE** | Not a NO-GO, but one of the five areas was not tested |
| **GO WITH CONDITIONS** | One to three major problems, a check that only partly finished, or more than ten minor problems |
| **GO** | All five areas tested, and none of the above |

## What it cannot do

- Automatic checks catch only part of WCAG. Have a person test with a screen reader before you claim a site conforms.
- It is not a penetration test.
- Speed is measured in a lab. Real visitors have other phones and other networks.
- It tests in Chromium only, not Safari or Firefox.
- No test can prove that a site has no bugs.

## Contributing

`npm test` audits small local sites: one full of planted bugs, one clean, one behind a bot wall. If Greenlight missed something or raised a false alarm, the best report is a page added to [`test/fixtures/site.mjs`](test/fixtures/site.mjs) that shows it.

## Built on

[Playwright](https://playwright.dev) (Apache 2.0), [axe-core](https://github.com/dequelabs/axe-core) (MPL 2.0) and [Lighthouse](https://github.com/GoogleChrome/lighthouse) (Apache 2.0). They are downloaded at setup and not included here.

[MIT License](LICENSE). From the maker of [The Overseer](https://github.com/pharo97/overseer).
