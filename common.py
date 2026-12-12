"""Shared config, storage and Gmail sending for the professor outreach agent."""

import json
import os
import re
import smtplib
import subprocess
import sys
from datetime import datetime
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from pathlib import Path

FROZEN = getattr(sys, "frozen", False)  # running inside the built Outreach Agent.app
HERE = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))  # code + static files
APP_SUPPORT = Path.home() / "Library" / "Application Support" / "Outreach Agent"
DATA_DIR = APP_SUPPORT / "data"
QUEUE_DIR = APP_SUPPORT / "queue"
LOG_DIR = APP_SUPPORT / "logs"
BUNDLE_ID = "com.outreachagent.app"
JOB_PREFIX = "com.outreachagent"  # launchd labels: com.outreachagent.research / .notify
CONFIG_FILE = DATA_DIR / "config.json"
PROFILE_FILE = DATA_DIR / "profile.json"
PITCH_FILE = DATA_DIR / "pitch.json"
NETWORK_FILE = DATA_DIR / "networking.json"
TARGETS_FILE = DATA_DIR / "net_targets.json"  # specific people you chose to reach out to
CONTACTED_FILE = DATA_DIR / "contacted.json"
RESEARCH_LOCK = DATA_DIR / "research.lock"
RESUME_FILE = DATA_DIR / "resume.pdf"  # attached to every email if present
KEYCHAIN_SERVICE = "email-agent"
CLAUDE_MODEL = os.environ.get("OUTREACH_MODEL", "claude-sonnet-5-5")  # model for every `claude -p` call

for d in (DATA_DIR, QUEUE_DIR, LOG_DIR):
    d.mkdir(parents=True, exist_ok=True)

# Apps launched from Finder get a minimal PATH; make sure `claude` and `security` resolve.
os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "/usr/bin:/bin")


def self_command(*args):
    """Command that re-runs this program (the .app binary when built) with extra args."""
    if FROZEN:
        return [sys.executable, *args]
    return [sys.executable, str(Path(__file__).resolve().parent / "outreach.py"), *args]

DEFAULT_CONFIG = {"email": "", "daily_count": 5, "net_daily_count": 3, "research_hour": 9, "review_hour": 18}

PROFILE_FIELDS = [
    # key, label, required, placeholder
    ("name", "Full name", True, "Jane Doe"),
    ("grade", "Grade", True, "11th grade"),
    ("school", "High school", True, "Example High School"),
    ("location", "Location", True, "Austin, TX"),
    ("availability", "Availability", True, "Summer 2027, ~10 hrs/week during the school year"),
    ("remote", "Open to remote work", False, "Yes"),
    ("universities", "Preferred universities", False, "Optional — e.g. UT Austin, Rice"),
    ("avoid", "Fields to avoid", False, "Optional"),
    ("never_contact", "Never contact anyone at", False, "Optional — schools, companies or email domains, comma-separated (e.g. Example University, example.edu)"),
    ("interests", "Research interests", True, "Machine learning for medical imaging, computational biology"),
    ("skills", "Skills", True, "Python, PyTorch, AP Biology lab techniques"),
    ("projects", "Projects & experience", True, "Built a CNN that classifies chest X-rays (github.com/…)"),
    ("style", "Extra instructions for the emails", False, "Optional — e.g. mention I placed at state science fair"),
]


PITCH_FIELDS = [
    # key, label, required, placeholder
    ("title", "Project title", True, "Detecting early diabetic retinopathy from smartphone eye photos"),
    ("question", "Research question or idea", True, "Can a small CNN trained on low-cost smartphone fundus images flag early retinopathy as well as clinic cameras?"),
    ("motivation", "Why it matters to you", False, "My grandfather lost vision late because screening wasn't available near him."),
    ("progress", "What you've done so far", False, "Collected 2 public datasets, trained a baseline ResNet (78% accuracy), notes at github.com/…"),
    ("ask", "What you're asking for", True, "Feedback on my approach and, if possible, mentorship or access to lab data over the summer."),
    ("keywords", "Fields / keywords to match professors on", False, "ophthalmology imaging, medical computer vision, mobile health"),
]


NETWORK_FIELDS = [
    # key, label, required, placeholder
    ("goal", "What you want to learn or get out of it", True, "How people get started in product management at health-tech startups"),
    ("ask", "What you want to talk about on the coffee chat", True, "How they got started and what they'd do in my position"),
    ("industries", "Industries", True, "Health tech, medical devices, biotech startups"),
    ("roles", "Roles or kinds of people", False, "Founders, product managers, engineers"),
    ("companies", "Companies or kinds of companies", False, "Early-stage Austin startups"),
    ("where", "Location", False, "Austin area, or remote anywhere in the US"),
    ("offer", "What you can offer or share", False, "I built a chest X-ray classifier and can share what I learned"),
    ("avoid", "People or companies to skip", False, "Recruiters, very large companies"),
]


def log(msg):
    print(f"{datetime.now():%Y-%m-%d %H:%M:%S} {msg}", flush=True)


def read_json(path, default):
    try:
        return json.loads(Path(path).read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def write_json(path, data):
    tmp = Path(path).with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2))
    tmp.replace(path)


def config():
    cfg = {**DEFAULT_CONFIG, **read_json(CONFIG_FILE, {})}
    cfg["email"] = os.environ.get("EMAIL_ADDRESS", cfg["email"]).strip()
    return cfg


def profile():
    return read_json(PROFILE_FILE, {})


def missing_profile_fields():
    p = profile()
    return [label for key, label, req, _ in PROFILE_FIELDS if req and not str(p.get(key, "")).strip()]


def profile_text():
    p = profile()
    return "\n".join(f"{label}: {p[key]}" for key, label, _, _ in PROFILE_FIELDS if str(p.get(key, "")).strip())


def pitch():
    return read_json(PITCH_FILE, {})


def pitch_active():
    p = pitch()
    return bool(p.get("enabled")) and all(str(p.get(k, "")).strip() for k, _, req, _ in PITCH_FIELDS if req)


def pitch_text():
    p = pitch()
    return "\n".join(f"{label}: {p[key]}" for key, label, _, _ in PITCH_FIELDS if str(p.get(key, "")).strip())


def networking():
    return read_json(NETWORK_FILE, {})


def networking_active():
    n = networking()
    return all(str(n.get(k, "")).strip() for k, _, req, _ in NETWORK_FIELDS if req)


def networking_text():
    n = networking()
    return "\n".join(f"{label}: {n[key]}" for key, label, _, _ in NETWORK_FIELDS if str(n.get(key, "")).strip())


def never_contact():
    """The profile's "Never contact anyone at" list, split into email domains and org names."""
    items = [i.strip().lower() for i in re.split(r"[,;\n]", profile().get("never_contact", "")) if i.strip()]
    domains = [i.lstrip("@") for i in items if " " not in i and "." in i]
    return domains, [i for i in items if i.lstrip("@") not in domains]


def never_contact_text():
    """For prompts: the list as the user typed it, or "" if empty."""
    return profile().get("never_contact", "").strip()


def on_never_contact(d):
    """True if a draft is at an org on the never-contact list (by email domain or university/company name)."""
    domains, names = never_contact()
    domain = d.get("email", "").lower().rsplit("@", 1)[-1]
    org = f'{d.get("university", "")} {d.get("company", "")}'.lower()
    return (any(domain == b or domain.endswith("." + b) for b in domains)
            or any(n in org for n in names))


def track(d):
    """Which section a draft belongs to: professor outreach ("research") or "networking"."""
    return d.get("track", "research")


def app_password(address=None):
    out = subprocess.run(
        ["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", address or config()["email"], "-w"],
        capture_output=True, text=True,
    )
    return out.stdout.strip() if out.returncode == 0 else None


def set_app_password(address, password):
    subprocess.run(
        ["security", "add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", address, "-w", password],
        check=True, capture_output=True,
    )


def queue_files():
    return sorted(QUEUE_DIR.glob("*.json"))


def all_drafts():
    return [d for f in queue_files() for d in read_json(f, [])]


def known_professors():
    """Emails and names already contacted or sitting in a queue, so research never repeats."""
    seen = {c["email"].lower(): c["name"] for c in read_json(CONTACTED_FILE, [])}
    for d in all_drafts():
        if d.get("status") != "rejected":
            seen[d["email"].lower()] = d["name"]
    return seen


def research_running():
    return bool(running_kind())


def running_kind():
    """"research", "networking" or "daily" while a run is in progress, else ""."""
    try:
        pid, _, kind = RESEARCH_LOCK.read_text().partition(" ")
        os.kill(int(pid), 0)
        return kind.strip() or "research"
    except (FileNotFoundError, ValueError, ProcessLookupError, PermissionError):
        return ""


def open_smtp():
    cfg = config()
    password = app_password()
    if not cfg["email"] or not password:
        raise RuntimeError("Gmail address or app password not set up")
    smtp = smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=30)
    smtp.login(cfg["email"], password)
    return smtp


def send_email(smtp, to, subject, body, attach_resume=True):
    """Sends one email and returns its Message-ID, used later to spot replies."""
    sender = config()["email"]
    msg = EmailMessage()
    msg["From"] = formataddr((profile().get("name", "").strip().title(), sender))
    msg["To"] = to
    msg["Subject"] = subject
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=sender.split("@")[-1])
    msg.set_content(body)
    if attach_resume and RESUME_FILE.exists():
        msg.add_attachment(RESUME_FILE.read_bytes(), maintype="application",
                           subtype="pdf", filename="Resume.pdf")
    smtp.send_message(msg)
    return msg["Message-ID"]
