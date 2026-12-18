# Outreach Agent

A macOS app that helps high school students cold-email university professors about research
opportunities, and reach out to people in industry for coffee chats.

Each run uses the [Claude Code](https://claude.com/claude-code) CLI with web search to find real,
current professors who fit your interests, read one of their recent papers, and draft a personal
email to each. **Nothing is ever sent automatically.** Drafts wait in a Review screen until you
edit and approve them, then go out through your own Gmail account.

## Features

- **Professor research** — finds faculty whose recent work matches your profile, with the paper
  each email references and the official page where the email address was found. Every address is
  re-checked against that page and drafts are marked verified or not.
- **One real question per email** — each professor email asks a single plain-language question about
  a detail inside their paper, adds your reasoned guess at the answer, and asks only for a short
  reply (plus a line about a 20 minute call). No summary of their abstract, no list of your own
  achievements, and a casual subject line that names the paper.
- **Project pitch (optional)** — describe a project you want to pitch and the agent picks
  professors closest to it and builds the email around your ask.
- **Networking** — finds people in industry by your goals, or researches specific people you name,
  and drafts coffee-chat requests.
- **Human-writing pass** — a second pass rewrites every draft using `writing_guide.md` so it reads
  like a student wrote it, not a chatbot.
- **Review and send** — edit, approve or reject drafts; your resume PDF is attached to professor
  emails if you upload one.
- **Replies and coffee chats** — checks Gmail (read-only) for replies, flags out-of-office
  messages, and tracks who said yes to a coffee chat and when.
- **Never contact list** — schools, companies or email domains the agent should skip, enforced
  both in the search and again at send time.
- **Daily schedule (optional)** — a launchd job researches at a set hour and reminds you to review.
- **Phone access (optional)** — password-protected access from your phone on the same Wi-Fi or
  over Tailscale. Private-network addresses only.

## Requirements

- macOS
- Python 3.9+ (the one from `xcode-select --install` works)
- [Claude Code](https://claude.com/claude-code) installed and signed in (`claude auth login`).
  Research runs are billed to that account; a professor run costs roughly $0.50–$1 per person.
- A Gmail account with 2-Step Verification and an
  [app password](https://myaccount.google.com/apppasswords). The app password is stored in your
  macOS Keychain, never in a file.

## Install

Paste this into Terminal:

```sh
git clone https://github.com/heloo-star/Outreach-Agent.git && cd Outreach-Agent && ./install.sh
```

That builds `Outreach Agent.app`, installs it to `~/Applications`, pins it to your Dock and
opens it. After that, launch it from the Dock, Spotlight or Launchpad like any other app.
(Use `./install.sh --no-dock` to skip the Dock icon.)

To update, `git pull` and run `./install.sh` again; your data is kept. To remove the app, its Dock
icon and its schedule, run `./uninstall.sh`.

**Without installing:** `python3 app.py` runs the same app in your browser at
http://127.0.0.1:8787, using only the Python standard library.

If you change the code, `./build_app.sh` rebuilds the app into `build/dist` without installing it.

## First-time setup

1. **Setup** — enter your Gmail address and app password, then run the checks.
2. **Profile** — fill in who you are, your interests, skills and projects. Be specific: the
   matches are only as good as this. Add anything to skip under *Never contact anyone at*.
3. **Find professors now** — wait a few minutes, then review the drafts.
4. Optionally turn on the daily schedule, a project pitch, or networking.

## Where your data lives

Everything stays on your Mac in `~/Library/Application Support/Outreach Agent/`: your profile,
drafts, sent history, logs and resume. Your Gmail app password is in the Keychain under the
service `email-agent`. Nothing in this repo contains personal data.

## Configuration

| Setting | Where |
| --- | --- |
| Emails per run, schedule hours | Setup screen |
| Claude model | `OUTREACH_MODEL` environment variable (default `claude-sonnet-5-5`) |
| Email voice and banned phrases | `writing_guide.md` |
| Research and email rules | prompts at the top of `research.py` |

## Please use it responsibly

Professors and professionals get a lot of email. Keep runs small, read every draft before you send
it, and don't claim anything that isn't true about you. The agent only uses addresses printed on
public pages, never guesses them, and never uses data-broker sites.

## License

MIT. `writing_guide.md` is adapted from the "humanizer" skill by blader (MIT), based on Wikipedia's
[Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing).
