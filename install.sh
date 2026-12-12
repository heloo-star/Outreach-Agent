#!/bin/zsh
# One-step install: builds Outreach Agent.app, puts it in ~/Applications, pins it to the Dock and opens it.
# Run from the repo folder:  ./install.sh      (add --no-dock to skip the Dock icon)
set -e
DIR=${0:A:h}
APP_NAME="Outreach Agent"
APP=~/Applications/"$APP_NAME.app"

say() { print -P "%F{green}==>%f $1"; }
warn() { print -P "%F{yellow}warning:%f $1"; }
die() { print -P "%F{red}error:%f $1" >&2; exit 1; }

[[ $(uname) == Darwin ]] || die "Outreach Agent only runs on macOS."
command -v python3 >/dev/null || die "Python 3 not found. Install it with \`xcode-select --install\` or from python.org."
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || die "Python 3.9 or newer is needed (found $(python3 -V))."

if ! command -v claude >/dev/null && [[ ! -x /opt/homebrew/bin/claude && ! -x /usr/local/bin/claude && ! -x ~/.local/bin/claude ]]; then
  warn "Claude Code isn't installed. The app needs it to research professors."
  warn "Install it from https://claude.com/claude-code, then run \`claude auth login\`."
fi

# Quit a running copy so the bundle can be replaced.
osascript -e 'quit app id "com.outreachagent.app"' 2>/dev/null || true

say "Building $APP_NAME.app (the first build downloads its tools and takes a minute or two)"
$DIR/build_app.sh

say "Installing to ~/Applications"
mkdir -p ~/Applications
rm -rf "$APP"
cp -R $DIR/build/dist/"$APP_NAME.app" "$APP"
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true

if [[ $1 != --no-dock ]]; then
  if defaults read com.apple.dock persistent-apps 2>/dev/null | grep -qE "Outreach( |%20)Agent\.app"; then
    say "Already in the Dock"
  else
    say "Adding to the Dock"
    defaults write com.apple.dock persistent-apps -array-add \
      "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>$APP</string><key>_CFURLStringType</key><integer>0</integer></dict></dict></dict>"
    killall Dock
  fi
fi

say "Opening $APP_NAME"
open "$APP"
say "Done. Start with the Setup tab: add your Gmail address and app password, then fill in your Profile."
