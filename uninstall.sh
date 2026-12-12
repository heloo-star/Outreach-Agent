#!/bin/zsh
# Removes Outreach Agent.app, its Dock icon and its daily schedule.
# Your profile, drafts and sent history in ~/Library/Application Support/Outreach Agent are kept.
for name in research notify; do
  f=~/Library/LaunchAgents/com.outreachagent.$name.plist
  [[ -f $f ]] && { launchctl unload $f 2>/dev/null; rm $f; echo "removed $f"; }
done
osascript -e 'quit app id "com.outreachagent.app"' 2>/dev/null
rm -rf ~/Applications/"Outreach Agent.app" && echo "removed Outreach Agent.app"

# Drop the Dock icon, if there is one.
if defaults read com.apple.dock persistent-apps 2>/dev/null | grep -qE "Outreach( |%20)Agent\.app"; then
  defaults export com.apple.dock - | python3 -c '
import plistlib, sys
d = plistlib.loads(sys.stdin.buffer.read())
d["persistent-apps"] = [a for a in d.get("persistent-apps", [])
    if "Outreach%20Agent.app" not in a.get("tile-data", {}).get("file-data", {}).get("_CFURLString", "").replace(" ", "%20")]
plistlib.dump(d, sys.stdout.buffer)' | defaults import com.apple.dock - && killall Dock && echo "removed Dock icon"
fi
