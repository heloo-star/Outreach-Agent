#!/usr/bin/env python3
"""Research runs: find professors (or networking contacts), draft personalized emails, queue them.

Nothing is sent here. Professor drafts land in queue/YYYY-MM-DD.json and networking drafts in
queue/net-YYYY-MM-DD.json, with status "pending", and are sent only after approval in the app.
"""

import json
import re
import subprocess
import sys
import urllib.request
import uuid
import os
from datetime import date

from common import (APP_SUPPORT, CLAUDE_MODEL, DATA_DIR, HERE, QUEUE_DIR, RESEARCH_LOCK, TARGETS_FILE, config,
                    known_professors, log, on_never_contact, missing_profile_fields, never_contact_text, networking_active, networking_text,
                    pitch_active, pitch_text, profile_text, read_json, write_json)

WRITING_GUIDE = HERE / "writing_guide.md"
FOCUS_FILE = DATA_DIR / "research_focus.json"  # areas recent runs started from, so each run tries a new one

SCHEMA = {
    "type": "object",
    "properties": {
        "focus": {"type": "string", "description": "The area of the student's interests this run started from"},
        "professors": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "title": {"type": "string"},
                    "university": {"type": "string"},
                    "department": {"type": "string"},
                    "email": {"type": "string"},
                    "email_source_url": {"type": "string", "description": "Official page where the email address is printed"},
                    "profile_url": {"type": "string"},
                    "research_summary": {"type": "string", "description": "2-3 sentences, with the specific recent paper/project referenced"},
                    "paper_url": {"type": "string"},
                    "why_match": {"type": "string", "description": "How the student's own project, skills or interests (named from the profile) connect to this professor's specific work"},
                    "subject": {"type": "string"},
                    "body": {"type": "string"},
                },
                "required": ["name", "university", "email", "email_source_url", "profile_url",
                             "research_summary", "paper_url", "why_match", "subject", "body"],
            },
        }
    },
    "required": ["focus", "professors"],
}

SUBJECT_STYLE = """

Subject line: casual and friendly, like a curious student wrote it, not a formal letter. Name the
specific paper, project or topic in a few plain words, under about 9 words. Shapes that work:
"Quick question about your X paper", "Curious about something in your X paper",
"A question after reading your X paper". Vary the wording from email to email. Never say the student
is in high school or name a grade in the subject, don't start with "Inquiry" or "Request", and never
put the time or meeting ask in the subject (no "20 min chat", "coffee chat?" or "quick call"). No
emojis, all caps, exclamation marks, slang or fake "Re:". Only the subject gets casual: the body stays
as polite and professional as the rest of these instructions say."""

PROMPT ="""You are a research assistant helping a high school student find university professors to
cold-email about research opportunities. Use web search and fetch to research real, current faculty.

STUDENT PROFILE:
{profile}

{pitch_block}
TASK: Find exactly {n} professors who are a strong fit for {fit_target}, then draft one email to each.

FOCUS FOR THIS RUN: Pick one specific area within {focus_source} to start from, different from
these recently used ones: {recent}. Put it in the focus field. If that area runs dry, branch into
another area of the same interests rather than returning fewer than {n} professors.

Rules:
- Only current faculty (assistant/associate/full professor) at accredited universities. Search
  universities anywhere, not just ones near the student's location: pick on research fit, and spread
  picks across different universities and regions rather than clustering in one area. Since most
  will be far away, frame the ask around remote work. If the profile lists preferred universities,
  include some from that list but don't limit yourself to them. Prefer labs whose pages mention
  outreach, undergraduates or high school students.
- The email address MUST be copied exactly from an official university page you actually fetched;
  put that page in email_source_url. Never guess or construct an address. If you can't find one,
  pick a different professor.
- Reference a specific paper or project from the last ~3 years that you actually read about; give
  its URL in paper_url. Do not invent titles or findings.
{blocked}- Skip anyone in this already-contacted list, and check each candidate against it before you research
  them: {exclude}
- Be honest about being a high school student. Don't claim skills or experience that aren't in the
  profile.

Email style: 90 to 130 words, plain text, no flattery or exaggeration. Every email must be personal
to that professor; never send an email that could go to someone else with only the name changed.
The email is built around ONE question about their paper:
- Name the paper the way a person would in conversation ("your paper on X"), not by its full title,
  and don't summarise it back to them.
- State one specific detail from INSIDE the paper that the abstract alone doesn't give (an example,
  a dataset, a setting, a design choice or a result), in one short sentence.
- Ask one question about that detail, in a single sentence with one question mark: what happens if
  it changes, why it was done that way, or how much of the result depends on it. Use plain words a
  sharp high school student would use: no symbols, parameter values or equation-level detail. The
  paper should not already answer it, and the student should be able to talk about it for five
  minutes if the professor replies.
- Follow it with one sentence giving the student's own reasoned guess at the answer, with a
  because-clause, so the professor can confirm or correct it.
- Don't describe the student's own projects, skills, tools or anything the student has built or done
  on their own (unless the pitch instructions below say to pitch a project).
- Never say or imply the student is new to the subject, a beginner or inexperienced, and never
  apologise for the question ("sorry if this is basic", "forgive me if"). Write as someone who
  understood the work.
- Introduce the student in one sentence as "a student at <school>", either before the question or
  right after it. Never state the grade or year, and never say or imply they are a college student.
- The ask is small: one short line saying a sentence or two by email would answer it, then one
  sentence saying the student would love to discuss their questions on a 20 minute call. Don't ask
  to join the lab or for an internship in this first email.
Vary the order and the wording of the introduction, the closing line and the call sentence from one
email to the next, so no two emails in a batch share a skeleton. Sign off with "Thank you," and the
student's name. Follow any extra instructions in the profile.
{pitch_style}"""

PITCH_BLOCK = """
RESEARCH PROJECT THE STUDENT WANTS TO PITCH:
{pitch}
"""

PITCH_STYLE = """
Because the student has a project to pitch: choose professors whose own research is closest to the
project (use its keywords), and in why_match say exactly how their work connects to it. In the email,
after the sentence about the professor's paper, pitch the project in 2-3 sentences (the question,
what the student has done so far, only if given) and make the student's ask from the project the
main request. Don't overstate results or invent progress.
"""

NET_SCHEMA = {
    "type": "object",
    "properties": {
        "contacts": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "title": {"type": "string", "description": "Their current role"},
                    "company": {"type": "string"},
                    "industry": {"type": "string"},
                    "email": {"type": "string"},
                    "email_source_url": {"type": "string", "description": "Public page where the email address is printed"},
                    "email_type": {"type": "string", "enum": ["personal", "shared"],
                                   "description": "personal = their own address; shared = a team inbox like info@ or press@"},
                    "profile_url": {"type": "string", "description": "Their bio, team page or personal site"},
                    "recent_work": {"type": "string", "description": "2-3 sentences on the specific recent thing the email references"},
                    "work_url": {"type": "string"},
                    "why_match": {"type": "string"},
                    "subject": {"type": "string"},
                    "body": {"type": "string"},
                },
                "required": ["name", "title", "company", "email", "email_source_url", "email_type", "recent_work",
                             "work_url", "why_match", "subject", "body"],
            },
        }
    },
    "required": ["contacts"],
}

NET_PROMPT = """You are a research assistant helping a high school student build a professional network by
cold-emailing people who work in business and industry (not academia). Use web search and fetch to
research real people in their current roles.

STUDENT PROFILE:
{profile}

NETWORKING GOALS:
{goals}

TASK: Find exactly {n} people who fit the goals above, then draft one email to each.

Rules:
- Real people currently in the role, at real companies or organizations (startups, small and mid-size
  businesses, local companies, nonprofits or larger companies). Follow the goals on industry, role,
  company and location. Prefer people who seem open to hearing from students: they mentor, speak at
  events, write or post publicly, or say so on their site.
- Skip university faculty. This is for people outside academia.
{blocked}- The email address MUST be a work or public contact address printed on a page you actually fetched
  (company team or contact page, personal website, speaker or press page, public newsletter). Put that
  page in email_source_url. Never guess an address from a name pattern, and never use data-broker,
  leaked-data or "find anyone's email" sites. If you can't find a published address, pick someone else.
- Strongly prefer the person's own address. Use a shared inbox (info@, hello@, press@, contact@) only
  for a small company where it plausibly reaches them, and set email_type to "shared". Never use
  careers, sales, support or billing inboxes. Don't mention which inbox it is in the email.
- Reference one specific, recent thing they did that you actually read about (an article, interview,
  podcast, talk, product launch or post) and give its URL in work_url. Do not invent details.
- Skip anyone in this already-contacted list: {exclude}
- Be honest about being a high school student. Don't claim skills or experience that aren't in the
  profile.

Email style: under 150 words, plain text, no flattery or sales language. One line on who the student
is, then the specific thing of theirs the student read or watched and one real reason it was
interesting (genuine interest in their work; don't describe the student's own projects, skills or
anything the student has built or done, and never say the student is new to the field or apologise
for asking), then ask for a coffee chat: a short (15 to 20 minute) conversation over coffee if they're
nearby, or a video call if not, to talk about the goals above. Name the coffee chat directly and ask
whether they'd be open to it and what time might work for them. Make it easy to say no. Don't ask for a job or internship unless the goals say to. Sign off
with the student's name and school only. Introduce the student as "a student at <school>": never
state the grade or year, and never say or imply they are a college student. Follow any extra
instructions in the profile."""

TARGET_SCHEMA = {
    "type": "object",
    "properties": {
        "contacts": {"type": "array", "items": {
            **NET_SCHEMA["properties"]["contacts"]["items"],
            "properties": {**NET_SCHEMA["properties"]["contacts"]["items"]["properties"], "target_id": {"type": "string"}},
            "required": NET_SCHEMA["properties"]["contacts"]["items"]["required"] + ["target_id"]}},
        "not_found": {"type": "array", "items": {
            "type": "object",
            "properties": {"target_id": {"type": "string"}, "reason": {"type": "string", "description": "One short sentence"}},
            "required": ["target_id", "reason"]}},
    },
    "required": ["contacts", "not_found"],
}

TARGET_PROMPT = """You are a research assistant helping a high school student cold-email specific people in
business and industry for networking. The student chose these people themselves:

{targets}

STUDENT PROFILE:
{profile}

NETWORKING GOALS:
{goals}

For EACH person above, using web search and fetch:
- Confirm who they are: their current role at the named company. Use the student's note to tell apart
  people with the same name. If you can't confidently identify them, or they no longer work there,
  put them in not_found with a short reason (mention where they work now if you found that).
- The email address MUST be a work or public contact address printed on a page you actually fetched
  (company team or contact page, personal website, speaker or press page, public newsletter). Put that
  page in email_source_url. Never guess an address from a name pattern, and never use data-broker,
  leaked-data or "find anyone's email" sites. Strongly prefer their own address; use a shared inbox
  (info@, hello@, press@, contact@) only at a small company where it plausibly reaches them, and set
  email_type to "shared". Never use careers, sales, support or billing inboxes. If there is no
  usable published address, put them in not_found with reason "No published email address found".
- Reference one specific, recent thing they did that you actually read about (an article, interview,
  podcast, talk, product launch or post) and give its URL in work_url. Do not invent details.
- Set target_id to the id shown for that person.
- Be honest about being a high school student. Don't claim skills or experience that aren't in the
  profile. Don't mention which inbox the email goes to.

Email style: under 150 words, plain text, no flattery or sales language. One line on who the student
is, then the specific thing of theirs the student read or watched and one real reason it was
interesting (genuine interest in their work; don't describe the student's own projects, skills or
anything the student has built or done, and never say the student is new to the field or apologise
for asking), then ask for a coffee chat: a short (15 to 20 minute) conversation over coffee if they're
nearby, or a video call if not, to talk about the goals above. Name the coffee chat directly and ask
whether they'd be open to it and what time might work for them. Make it easy to say no. Don't ask for a job or internship unless the goals say to. Sign off
with the student's name and school only. Introduce the student as "a student at <school>": never
state the grade or year, and never say or imply they are a college student. Follow any extra
instructions in the profile."""

HUMANIZE_SCHEMA = {
    "type": "object",
    "properties": {"emails": {"type": "array", "items": {
        "type": "object",
        "properties": {"id": {"type": "string"}, "subject": {"type": "string"}, "body": {"type": "string"}},
        "required": ["id", "subject", "body"]}}},
    "required": ["emails"],
}

HUMANIZE_PROMPT = """Edit each email below so it reads like a real high school student wrote it, following
this writing guide exactly. Return every email with the same id. Rewrite each subject to follow this
rule (keep the body's tone as the guide says):{subject_style}

<writing_guide>
{guide}
</writing_guide>

STUDENT PROFILE (the only source of facts about the student):
{profile}

<emails>
{emails}
</emails>
"""


def blocked_rule(extra=""):
    """Prompt line for the profile's never-contact list, or nothing if it's empty."""
    text = never_contact_text()
    return f"- Never pick anyone at {text}{extra}.\n" if text else ""


PROMPT += SUBJECT_STYLE
NET_PROMPT += SUBJECT_STYLE
TARGET_PROMPT += SUBJECT_STYLE


def email_on_page(email, url):
    """Check the address really appears on the cited page (catches hallucinated emails)."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        html = urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "ignore").lower()
    except Exception:
        return False
    user, _, domain = email.lower().partition("@")
    if email.lower() in html or f"mailto:{email.lower()}" in html:
        return True
    # Common obfuscations: "user [at] dept [dot] edu", "user at domain"
    loose = re.sub(r"\s*[\[({]\s*(at|dot)\s*[\])}]\s*|\s+(at|dot)\s+",
                   lambda m: "@" if (m.group(1) or m.group(2)) == "at" else ".", html)
    return f"{user}@{domain}" in loose


def main(force=False, kind="daily"):
    """kind: "research" (professors), "networking" / "targets" (only ever started by hand), or "daily"
    (the schedule, professors only)."""
    missing = missing_profile_fields()
    if missing:
        sys.exit(f"Profile incomplete, missing: {', '.join(missing)}")
    if kind == "targets":
        RESEARCH_LOCK.write_text(f"{os.getpid()} networking")
        try:
            research_targets(QUEUE_DIR / f"net-{date.today()}.json")
        finally:
            RESEARCH_LOCK.unlink(missing_ok=True)
        return
    if kind == "networking" and not networking_active():
        sys.exit("Networking goals incomplete. Fill them in under Networking > Goals.")
    kinds = ["networking"] if kind == "networking" else ["research"]  # the daily schedule never networks

    RESEARCH_LOCK.write_text(f"{os.getpid()} {kind}")
    try:
        for k in kinds:
            today_file = QUEUE_DIR / (f"{date.today()}.json" if k == "research" else f"net-{date.today()}.json")
            if today_file.exists() and not force:
                log(f"today's {k} queue already exists, skipping")
                continue
            (research if k == "research" else network)(today_file)
    finally:
        RESEARCH_LOCK.unlink(missing_ok=True)


def network(today_file):
    count = int(config()["net_daily_count"])
    seen = known_professors()
    exclude = ", ".join(f"{n} <{e}>" for e, n in seen.items()) or "(none yet)"
    log(f"networking: researching {count} people ({len(seen)} excluded)")

    result = subprocess.run(
        ["claude", "-p", "--model", CLAUDE_MODEL,
         "--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch",
         "--strict-mcp-config", "--max-budget-usd", str(max(3, count)),  # networking costs about $0.70 a person
         "--output-format", "json", "--json-schema", json.dumps(NET_SCHEMA)],
        input=NET_PROMPT.format(profile=profile_text(), goals=networking_text(), n=count, exclude=exclude,
                                blocked=blocked_rule()),
        capture_output=True, text=True, timeout=1800, cwd=APP_SUPPORT,
    )
    if result.returncode != 0:
        sys.exit(f"claude failed: {result.stderr.strip()[:1000] or result.stdout[:1000]}")
    out = json.loads(result.stdout)
    people = (out.get("structured_output") or {}).get("contacts", [])
    log(f"claude returned {len(people)} networking contacts (cost ${out.get('total_cost_usd', 0):.2f})")

    drafts = read_json(today_file, [])
    for p in people:
        if p["email"].lower() in seen:
            log(f"dropping duplicate {p['name']}")
            continue
        if on_never_contact(p):
            log(f"dropping {p['name']} ({p['company']}): on never-contact list")
            continue
        p["verified"] = email_on_page(p["email"], p["email_source_url"])
        p["id"] = uuid.uuid4().hex[:8]
        p["status"] = "pending"
        p["track"] = "networking"
        p["found_at"] = date.today().isoformat()
        drafts.append(p)
        seen[p["email"].lower()] = p["name"]
        log(f"queued {p['name']} ({p['company']}) verified={p['verified']}")

    humanize([d for d in drafts if d["status"] == "pending" and not d.get("humanized")])
    write_json(today_file, drafts)


def research_targets(today_file):
    """Research the specific people the student added, and record what happened to each one."""
    targets = read_json(TARGETS_FILE, [])
    todo = [t for t in targets if t["status"] in ("waiting", "researching")]
    if not todo:
        log("networking: no people waiting to be researched")
        return
    seen = known_professors()

    def mark(ids, **changes):
        cur = read_json(TARGETS_FILE, [])  # re-read: the app may have changed the list meanwhile
        for t in cur:
            if t["id"] in ids:
                t.update(changes)
        write_json(TARGETS_FILE, cur)

    mark({t["id"] for t in todo}, status="researching", reason="")
    listing = "\n".join(f'- id {t["id"]}: {t["name"]} at {t["company"]}' + (f' (note: {t["note"]})' if t.get("note") else "")
                        for t in todo)
    log(f"networking: researching {len(todo)} chosen people")
    result = subprocess.run(
        ["claude", "-p", "--model", CLAUDE_MODEL,
         "--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch",
         "--strict-mcp-config", "--max-budget-usd", str(max(3, len(todo))),
         "--output-format", "json", "--json-schema", json.dumps(TARGET_SCHEMA)],
        input=TARGET_PROMPT.format(targets=listing, profile=profile_text(), goals=networking_text() or "(none given)"),
        capture_output=True, text=True, timeout=1800, cwd=APP_SUPPORT,
    )
    try:
        out = json.loads(result.stdout)
        res = out.get("structured_output") or {}
    except json.JSONDecodeError:
        out, res = {}, {}
    if result.returncode != 0 or not res:
        mark({t["id"] for t in todo}, status="waiting", reason="The last research run failed. Try again.")
        sys.exit(f"claude failed: {result.stderr.strip()[:1000] or result.stdout[:1000]}")
    log(f"claude returned {len(res.get('contacts', []))} drafts, {len(res.get('not_found', []))} not found "
        f"(cost ${out.get('total_cost_usd', 0):.2f})")

    ids = {t["id"] for t in todo}
    drafts, handled = read_json(today_file, []), set()
    for p in res.get("contacts", []):
        tid = p.pop("target_id", "")
        if tid not in ids or tid in handled:
            continue
        handled.add(tid)
        if p["email"].lower() in seen:
            mark({tid}, status="already_contacted", reason=f"You've already contacted {p['email']}.")
            continue
        if on_never_contact(p):
            mark({tid}, status="not_found", reason="Works somewhere on your never-contact list.")
            continue
        p["verified"] = email_on_page(p["email"], p["email_source_url"])
        p.update(id=uuid.uuid4().hex[:8], status="pending", track="networking", chosen=True,
                 found_at=date.today().isoformat())
        drafts.append(p)
        seen[p["email"].lower()] = p["name"]
        mark({tid}, status="drafted", reason="", draft_id=p["id"])
        log(f"queued {p['name']} ({p['company']}) verified={p['verified']}")
    for nf in res.get("not_found", []):
        if nf["target_id"] in ids and nf["target_id"] not in handled:
            handled.add(nf["target_id"])
            mark({nf["target_id"]}, status="not_found", reason=nf["reason"])
    if ids - handled:
        mark(ids - handled, status="not_found", reason="The research didn't come back with this person. Try again.")

    humanize([d for d in drafts if d["status"] == "pending" and not d.get("humanized")])
    write_json(today_file, drafts)


def find_professors(n, seen):
    """One Claude search run for n professors. Returns the list, or None if the run failed."""
    pitched = pitch_active()
    recent = read_json(FOCUS_FILE, [])
    exclude = ", ".join(f"{name} <{e}>" for e, name in seen.items()) or "(none yet)"
    log(f"researching {n} professors ({len(seen)} excluded)")
    try:
        result = subprocess.run(
            ["claude", "-p", "--model", CLAUDE_MODEL,
             "--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch",
             "--strict-mcp-config", "--max-budget-usd", "3",
             "--output-format", "json", "--json-schema", json.dumps(SCHEMA)],
            input=PROMPT.format(
                profile=profile_text(), n=n, exclude=exclude, blocked=blocked_rule(", including their medical schools and affiliated institutes"),
                recent=", ".join(recent) or "(none yet)",
                pitch_block=PITCH_BLOCK.format(pitch=pitch_text()) if pitched else "",
                fit_target="the student's research project and interests" if pitched else "the student's research interests",
                focus_source="the project's keywords and the student's interests" if pitched else "the student's research interests",
                pitch_style=PITCH_STYLE if pitched else ""),
            capture_output=True, text=True, timeout=1800, cwd=APP_SUPPORT,
        )
        out = json.loads(result.stdout) if result.returncode == 0 else None
    except (subprocess.TimeoutExpired, json.JSONDecodeError) as e:
        result, out = None, None
        log(f"claude failed: {e}")
    if out is None:
        if result is not None:
            log(f"claude failed: {result.stderr.strip()[:1000] or result.stdout[:1000]}")
        return None
    found = out.get("structured_output") or {}
    profs, focus = found.get("professors", []), found.get("focus", "").strip()
    if focus:
        write_json(FOCUS_FILE, ([focus] + [f for f in recent if f.lower() != focus.lower()])[:10])
    log(f"claude returned {len(profs)} professors, focus: {focus or 'not given'} (cost ${out.get('total_cost_usd', 0):.2f})")
    return profs


def research(today_file):
    count = int(config()["daily_count"])
    seen = known_professors()
    drafts, added = read_json(today_file, []), 0

    for attempt in range(2):  # the second pass only tops up a run that came back short
        need = count - added
        if need <= 0:
            break
        if attempt:
            log(f"only {added} of {count} found, searching again for {need} more")
        profs = find_professors(need, seen)
        if profs is None:
            if attempt:
                break  # keep what the first pass found
            sys.exit("research failed, nothing queued")
        for p in profs:
            if p["email"].lower() in seen:
                log(f"dropping duplicate {p['name']}")
                continue
            if on_never_contact(p):
                log(f"dropping {p['name']} ({p['university']}): on never-contact list")
                continue
            p["verified"] = email_on_page(p["email"], p["email_source_url"])
            p["id"] = uuid.uuid4().hex[:8]
            p["status"] = "pending"
            p["found_at"] = date.today().isoformat()
            p["pitched"] = pitch_active()
            drafts.append(p)
            seen[p["email"].lower()] = p["name"]
            added += 1
            log(f"queued {p['name']} ({p['university']}) verified={p['verified']}")
        write_json(today_file, drafts)  # saved before a top-up, so a failed second pass loses nothing

    humanize([d for d in drafts if d["status"] == "pending" and not d.get("humanized")])
    write_json(today_file, drafts)


def humanize(drafts):
    """Second pass: rewrite every email with the human writing guide. No tools, text only."""
    if not drafts:
        return
    emails = "\n\n".join(f'<email id="{d["id"]}">\nSubject: {d["subject"]}\n\n{d["body"]}\n</email>' for d in drafts)
    result = subprocess.run(
        ["claude", "-p", "--model", CLAUDE_MODEL, "--tools", "", "--strict-mcp-config", "--max-budget-usd", "1",
         "--output-format", "json", "--json-schema", json.dumps(HUMANIZE_SCHEMA)],
        input=HUMANIZE_PROMPT.format(guide=WRITING_GUIDE.read_text(), profile=profile_text(), emails=emails,
                                    subject_style=SUBJECT_STYLE),
        capture_output=True, text=True, timeout=600, cwd=APP_SUPPORT,
    )
    try:
        out = json.loads(result.stdout)
        edited = {e["id"]: e for e in (out.get("structured_output") or {}).get("emails", [])}
    except (json.JSONDecodeError, AttributeError):
        edited = {}
    if not edited:
        log(f"human-writing pass failed, keeping original drafts: {result.stderr.strip()[:300]}")
        return
    for d in drafts:
        e = edited.get(d["id"])
        if e and e["body"].strip():
            d["original_body"] = d["body"]
            d["subject"], d["body"] = e["subject"].strip(), _plain(e["body"].strip())
            d["humanized"] = True
    log(f"human-writing pass applied to {sum(d.get('humanized', False) for d in drafts)} emails "
        f"(cost ${out.get('total_cost_usd', 0):.2f})")


def _plain(text):
    """Belt and braces for the guide's no-dash, straight-quote rules."""
    text = re.sub(r"\s*[\u2014\u2013]\s*", ", ", text)
    return text.replace("\u201c", '"').replace("\u201d", '"').replace("\u2018", "'").replace("\u2019", "'")


if __name__ == "__main__":
    main(force="--force" in sys.argv,
         kind="targets" if "--targets" in sys.argv else "networking" if "--networking" in sys.argv
         else "research" if "--force" in sys.argv else "daily")
