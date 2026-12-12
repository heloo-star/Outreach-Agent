#!/bin/zsh
# Builds a standalone "Outreach Agent.app" (Python bundled inside) and installs it to ~/Applications.
# Your data lives in ~/Library/Application Support/Outreach Agent and is never touched by a rebuild.
set -e
DIR=${0:A:h}
B=$DIR/build
VENV=$B/.venv
APP_NAME="Outreach Agent"

[[ -x $VENV/bin/python ]] || { python3 -m venv $VENV; $VENV/bin/pip install -q pywebview pyinstaller pillow; }

# Icon
mkdir -p $B/icon.iconset
$VENV/bin/python $DIR/make_icon.py $B/icon-1024.png
for s in 16 32 128 256 512; do
  sips -z $s $s $B/icon-1024.png --out $B/icon.iconset/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) $B/icon-1024.png --out $B/icon.iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns $B/icon.iconset -o $B/icon.icns

# App bundle
$VENV/bin/pyinstaller --noconfirm --log-level WARN --windowed \
  --name "$APP_NAME" --icon $B/icon.icns --osx-bundle-identifier com.outreachagent.app \
  --add-data "$DIR/static:static" --add-data "$DIR/writing_guide.md:." --paths "$DIR" \
  --hidden-import app --hidden-import research --hidden-import common \
  --distpath $B/dist --workpath $B/work --specpath $B \
  $DIR/outreach.py

# Install (replaces the old browser launcher if present)
mkdir -p ~/Applications
rm -rf ~/Applications/"$APP_NAME.app"
cp -R $B/dist/"$APP_NAME.app" ~/Applications/
echo "Installed ~/Applications/$APP_NAME.app"
