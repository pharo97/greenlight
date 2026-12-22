# Severity and verdict

## Severity

Ask what happens to a real visitor, then how many visitors it happens to.

| Severity | Meaning | Examples |
|---|---|---|
| **critical** | The main thing people come to do is impossible, or people's data is exposed | Checkout fails. Sign-in is broken on phones. `.env` is public |
| **major** | The main thing works badly, or a group of people is shut out | A form loses what was typed. Text too faint to read. Main content takes over 4 seconds |
| **minor** | Something secondary is broken, or it is broken and easy to get around | A dead footer link. A missing image. Missing security headers |
| **trivial** | Polish | A typo. Last year's date in the footer |

- A rare critical problem on a page nobody opens is a major one. A "small" problem on the main button of the home page is not small.
- Missing security headers limit damage. They are not a hole. Keep them minor unless you can show harm.
- The scan never marks an accessibility problem critical. Raise it only when it stops people from doing the main thing on the site.
- "I do not like it" is not a finding. Name who is hurt, or what the site promised and did not do.

## Verdict

The tool works it out the same way every time:

1. Any critical problem, or more than three major ones: **NO-GO**.
2. Otherwise, any of the five areas not tested: **INCOMPLETE**. No news is not good news.
3. Otherwise, any major problem, a check that only partly finished, or more than ten minor problems: **GO WITH CONDITIONS**.
4. Otherwise: **GO**.
