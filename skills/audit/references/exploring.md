# Exploring a site

## Start with the reason the site exists

Find the one or two things the business needs a visitor to finish, and test those hardest.

| Site | Test first | Then |
|---|---|---|
| Shop | Find a product, choose options, basket total, get to payment (stop there) | Quantity 0 and 999, back button from checkout, sold-out items |
| Service business | Contact form, phone and email links, booking | Do prices, hours and address agree between pages? |
| App or SaaS | Sign-up form checks, pricing switch, demo | Error messages, forgotten password, empty states |
| Content | Search, article links, filters | Search for nothing, for emoji, for a word that is not there |
| Landing page | The main button, on a phone | Does it lead where its words promise? |

## Three ways to use it

- **The customer** does what the page asks, in order, on a phone and on a laptop.
- **The confused person** goes back halfway, reloads, uses only the keyboard, leaves fields empty, mistypes an email.
- **The careless one** double-clicks Send, pastes 5,000 characters, types `O'Brien`, `<b>hi</b>` and `😀`, loses the connection (`offline`).

These are for seeing how the site copes. Never try to break in, and never try passwords.

## How do you know it is a bug?

Compare it with something you can name: what the page itself says, how the rest of the site behaves, how other sites do it, what a visitor would expect, or a written standard. Put that in `expected`. If you cannot name one, leave it out.

If it happens only sometimes, run the same steps five times and report the count.

## Steps files

`greenlight play <run-folder> <file.json>` opens a fresh browser each time, runs the steps and prints what happened. Several can run at once.

```json
{
  "url": "/contact",
  "viewport": { "width": 375, "height": 812 },
  "steps": [
    { "do": "look", "on": "form" },
    { "do": "fill", "on": "role=textbox[name=\"Email\"]", "text": "not-an-email" },
    { "do": "click", "on": "role=button[name=\"Send\"]" },
    { "do": "expect", "text": "valid email" },
    { "do": "screenshot", "name": "after-send" }
  ]
}
```

| Step | Needs |
|---|---|
| `goto` | `url` on the same site |
| `click`, `dblclick`, `hover`, `check` | `on` |
| `fill` | `on`, `text`, and `repeat` to type it many times |
| `press` | `key`, such as `Tab`, `Enter` or `Escape`. `on` is optional |
| `select` | `on`, `value` |
| `scroll` | `by` in pixels, or `on` |
| `wait` | `ms`, up to 10000 |
| `back`, `reload`, `offline`, `online` | nothing |
| `resize` | `width`, `height` |
| `look` | `on` is optional. Returns what a screen reader would read, plus the form fields. It is the cheapest way to see a page |
| `screenshot` | `name` |
| `expect` | one or more of `text`, `visible`, `hidden`, `url` |

`on` takes any Playwright selector: `role=button[name="Buy"]`, `text=Pricing`, `#id`, or CSS.

Pictures are saved as `evidence/plays/<file name>-<name>.jpg`, and the result as `plays/<file name>.result.json`.

It stops at the first step that fails and takes a screenshot. After a click, `invalidFields` lists form fields the browser would refuse and what it says about them. A blocked form leaves the page as it was, so you cannot see what comes after a real submission: say that it was not tested. In the result, `stoppedWrites` lists requests that would have changed something. They were blocked, so an error that appears right after one is Greenlight's doing and not a bug. A form that reaches `stoppedWrites` with bad data in it did not check that data in the browser. The server might still refuse it, so say that.
