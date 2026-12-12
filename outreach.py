#!/usr/bin/env python3
"""Outreach Agent entry point — the binary inside Outreach Agent.app.

  (no args)            open the app window
  --research                          daily scheduled run (professors only; networking is never scheduled)
  --research --force [--networking]   run now, from "Find professors now" / "Find people now"
  --research --force --targets        research the specific people you added (Networking > Goals)
"""

import sys
import threading


def run_research():
    import research
    force = "--force" in sys.argv
    kind = ("targets" if "--targets" in sys.argv else "networking" if "--networking" in sys.argv
            else "research" if force else "daily")
    research.main(force=force, kind=kind)


def run_app():
    from http.server import ThreadingHTTPServer

    import webview

    import app
    from common import LOG_DIR, log

    # A GUI app has no terminal; keep a log the Activity screen can show.
    sys.stdout = sys.stderr = open(LOG_DIR / "app.log", "a", buffering=1)

    server = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)  # any free port, no clashes
    app.PORT = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log(f"Outreach Agent opened (port {app.PORT})")
    app.start_phone_if_enabled()

    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    webview.create_window("Outreach Agent", f"http://127.0.0.1:{app.PORT}/",
                          width=1240, height=860, min_size=(820, 600),
                          background_color="#141413")
    webview.start()
    server.shutdown()


if __name__ == "__main__":
    if "--research" in sys.argv:
        run_research()
    else:
        run_app()
