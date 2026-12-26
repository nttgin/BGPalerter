#!/bin/sh
set -e

# "run serve -- ..." is the documented command: up to 2.0.1 the entrypoint of
# this image was npm.
if [ "$1" = "run" ]; then
  set -- npm "$@"
fi

# The entrypoint of the node image
exec docker-entrypoint.sh "$@"
