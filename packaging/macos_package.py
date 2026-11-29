"""Create a drag-to-Applications DMG without editing the user's installation."""
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import time


def create_image(command):
    # Hosted Intel Macs can briefly reject image creation while resources settle.
    # Retry only the observed hdiutil diagnostic, never arbitrary build failures.
    for attempt in range(3):
        try:
            result = subprocess.run(command, check=True, capture_output=True, text=True, encoding='utf-8')
        except subprocess.CalledProcessError as error:
            sys.stdout.write(error.stdout or '')
            sys.stderr.write(error.stderr or '')
            busy = 'hdiutil: create failed - Resource busy' in (error.stderr or '').splitlines()
            if not busy or attempt == 2:
                raise
            delay = 2 * (attempt + 1)
            print('Disk image resource busy; retry %d/3 in %ds.' % (attempt + 2, delay), flush=True)
            time.sleep(delay)
        else:
            sys.stdout.write(result.stdout or '')
            sys.stderr.write(result.stderr or '')
            return


def main():
    base = Path(__file__).resolve().parent.parent
    stage = base / 'build' / 'dmg'
    stage.mkdir(parents=True, exist_ok=True)
    shutil.copytree(base / 'dist' / 'desktop' / 'MediaOrganizer.app', stage / 'MediaOrganizer.app', symlinks=True, dirs_exist_ok=True)
    applications = stage / 'Applications'
    if not applications.exists():
        applications.symlink_to('/Applications', target_is_directory=True)
    output = base / 'dist' / 'installers'
    output.mkdir(parents=True, exist_ok=True)
    create_image(['hdiutil', 'create', '-volname', 'Media Organizer', '-srcfolder', str(stage), '-ov', '-format', 'UDZO',
                  str(output / ('MediaOrganizer-macOS-' + platform.machine() + '.dmg'))])


if __name__ == '__main__':
    main()
