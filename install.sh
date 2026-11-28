#!/bin/sh
# Run from an extracted PhySpace release on its target host.
set -eu
release_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
exec python3 "$release_dir/scripts/install-executor.py" --bundle "$@"
