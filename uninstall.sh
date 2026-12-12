#!/bin/zsh
# Removes Outreach Agent.app and its daily schedule.
# Your profile, drafts and sent history in ~/Library/Application Support/Outreach Agent are kept.
for name in research notify; do
  f=~/Library/LaunchAgents/com.outreachagent.$name.plist
  [[ -f $f ]] && { launchctl unload $f 2>/dev/null; rm $f; echo "removed $f"; }
done
osascript -e 'quit app id "com.outreachagent.app"' 2>/dev/null
rm -rf ~/Applications/"Outreach Agent.app" && echo "removed Outreach Agent.app"
