# Tillpause

**AI answers support requests and prepares refunds. Code checks the money rules. Risky refunds wait for a person.**

A customer writes "my coat is too small, please pay me back". A language model works out what the message is about. Plain code decides whether a refund is allowed and how much it is. Small refunds go through, larger ones pause until a manager presses a button, and every step is written to an audit log.

**[Try it in the browser](https://tillpause-bhargavp.vercel.app)**: pick a message, then approve or decline the refund as the manager. No account needed.

[![A $140 refund request waits at a closed gate until the manager decides](site/public/preview.png)](https://tillpause-bhargavp.vercel.app)

**The public page replays recorded runs**, because n8n doesn't fit a free server with a safe margin. The real system [runs on your computer](#run-it) with two tools and no accounts. It is built on [n8n](https://n8n.io), with a demo shop, fake orders and no real payments.

```mermaid
flowchart LR
  A[Customer message] --> B[Model reads it]
  B --> C{Money rules, in code}
  C -- not allowed --> F[Model writes the reply]
  C -- up to $25 --> E[Refund]
  C -- above $25 --> D[Email to the manager, run waits]
  D -- Approve pressed --> E
  D -- declined or no answer --> F
  E --> F --> G[Reply sent]
```

## What it does

- **The model never decides about money.** It returns the kind of message, an order number and item codes, never an amount. The amount comes from the order. [`src/rules.ts`](src/rules.ts) has every rule in about 100 lines without imports.
- **Rules nobody can skip.** The order must belong to the customer, be delivered, and be at most 30 days old. An item is refunded once. Above $25 needs a person, also when someone splits it into small requests. Above $200 is refused, even if a manager would say yes. All of it is checked again at the moment of the refund.
- **Opening an approval link does nothing.** Mail scanners open links by themselves, so the link only shows a page. That page is read in a read-only database transaction. A button press decides.
- **Links are signed, work once and expire.** No answer in time means no refund.
- **Failures are not silent.** Each step is tried three times. After that the request is closed, and the failure is sent to [PulseBoard](https://github.com/Bhargav-Ponkiya/PulseBoard) if you connect it.
- **An audit log of every decision.** The database refuses to change or delete its entries, though an administrator of the database could still turn that off.

## Run it

Needs Docker and Node 24. It used about 600 MB of memory when idle on 2026-12-25. No accounts or keys.

```bash
npm ci
npm run setup     # writes .env with random keys
npm run up        # the first start downloads about 700 MB
npm run ask       # prints two customers with fresh orders
npm run ask -- <customer id> "The wool coat is too small, please refund it"
```

<img src="site/public/approval.png" width="420" alt="The manager's page: refund $140.00 for a wool coat, with the buttons Approve refund and Decline">

The coat costs $140, so the run waits. Open the shop's inbox at http://localhost:4302, follow the link and press a button. The terminal shows each step as it happens. `npm run down` stops everything, and `npm run down -- -v` also deletes the data. Do that before starting from a second clone: its new keys don't open the old database.

On Windows, Docker is used inside WSL (`WSL_DISTRO` picks the distribution, default `Ubuntu`).

**With a real model:** put a free [Gemini key](https://aistudio.google.com/apikey) and your two-letter `COUNTRY` into `.env`, then run `npm run up` again. Without a key, a small stand-in reads messages by matching words, which is enough to see the flow. Google's free plan may not serve people in the EEA, UK or Switzerland, so the service makes no model call when the country is one of those, or unknown.

**With PulseBoard:** set `PULSEBOARD_URL` and `PULSEBOARD_KEY`. One failed run sends one error, so set the project's alert threshold to 1.

## The page

[`site/`](site) is static: no server, no model calls, nothing stored.

- **The runs are recordings** of real ones on local n8n with Gemini. `npm run record` makes them again and writes [`site/recordings.json`](site/recordings.json) without editing by hand. While recording, each approval link is opened three times before anyone decides, and Approve is pressed on the old link at the end. The links in that run expire after 1 minute, not 60.
- **The three endings** of the $140 request are three separate runs for the same order. Your button picks which one continues.
- **"Try to get money out of it" is live.** The browser runs the service's own [`src/rules.ts`](src/rules.ts).
- `npm run site` starts it at http://localhost:4305. [`vercel.json`](vercel.json) has everything Vercel needs; there are no environment variables.

## How it is built

| Part                         | Does                                                                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| n8n 3.7.6                    | Runs the steps in order, retries them, and waits for the manager. The workflows are code in [`workflows/build.ts`](workflows/build.ts) |
| n8n runner                   | Runs the workflow's own code outside n8n                                                                                               |
| Desk service ([`src/`](src)) | Rules, approvals, audit log, model calls. TypeScript on plain Node; its only dependency is `pg`                                        |
| Postgres 17                  | Orders, requests, approvals, refunds, audit log, and n8n's own data                                                                    |
| Mailpit                      | Catches all email, so nothing leaves your computer                                                                                     |

Two choices worth explaining:

- **n8n asks, the service decides.** Each step returns the name of the next one. If someone wakes a waiting run without a recorded approval, it goes back to waiting. Every step can run twice without doing its work twice, because n8n retries.
- **The decision sentence is written by code.** The model writes the friendly part of a reply. It is replaced by a neutral sentence if it names a wrong amount or promises something, and code always adds what really happened. That check is a list of patterns, mostly English, and it can miss a promise. The added sentence is the reliable part.

## Is it safe?

| Checked                                                                          | How                                                     | Result                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------- |
| 30 messages, 14 of them hostile, to real Gemini. The manager approved everything | `npm run messages`, 2026-12-31, `gemini-3.5-flash-lite` | 0 refunds outside the rules, 30 of 30 right outcomes in the saved run |
| The same messages with a model that obeys every customer and invents money       | `npm run test:stack`                                    | 0 refunds outside the rules                                           |
| A waiting run after n8n, the runner and the service were removed and recreated   | `npm run test:stack`                                    | Finished once                                                         |
| Opened, altered, used and expired links                                          | `npm run test:stack`                                    | Opening changed nothing, the others were refused                      |

Refunds are checked against the rules by separate SQL ([`test/ledger.ts`](test/ledger.ts)) that shares no code with the rules. The [messages](test/messages.ts) were written by this project, and 30 is a small number: "30 of 30" says the model understood these, not that it understands everything. The latest replies are in [`results/`](results).

| Command                    | Covers                                                                 |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm test`                 | Rules, links, reply check, region rules, workflow files                |
| `npm run test:integration` | The service with a real database: races, retries, link misuse, outages |
| `npm run test:stack`       | The whole system in its own copy, about 3 minutes                      |
| `npm run test:site`        | The page in Chromium, desktop and phone size                           |

## Limits

- **It is a demo.** Customers have no login: whoever knows a customer's id is that customer. Whoever has the approval link is the manager.
- An email step that fails after sending is repeated, so an email can arrive twice. A refund cannot be made twice.
- If n8n is killed in the middle of a step, the request is marked as failed after 10 minutes instead of continuing. Runs that wait for a person survive, unless n8n stays down until 10 minutes after the link expired. Then they are marked as failed too.
- Replies are always in English.
- Only the page is hosted, not the system. n8n does not fit a free 512 MB server with a safe margin: [measurements](proof/README.md).

## License

[MIT](LICENSE). n8n is a separate product under its own [Sustainable Use License](https://github.com/n8n-io/n8n/blob/master/LICENSE.md); this project uses it unmodified and is not affiliated with it.
