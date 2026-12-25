#!/bin/sh
# Run from the repository root. The destination must be a new or empty directory.
set -eu
destination=${1:?Specify an empty Docker build directory}
mkdir -p "$destination/source"
test -z "$(ls -A "$destination/source")"
cp apps/evolution/Dockerfile.development "$destination/Dockerfile"
git rev-parse HEAD > "$destination/base.commit"
{
  cat "$destination/base.commit"
  git rev-parse 'HEAD^{tree}'
  git ls-tree -rt HEAD | awk '{print $3}'
} | git pack-objects --stdout > "$destination/base.pack"

# Copy only required source and lockfiles. In particular, never copy .git, .dev.vars or node_modules.
{
  git ls-files -z -- package.json package-lock.json tsconfig.json apps/game/package.json \
    apps/evolution/package.json packages world scripts/check-scenario-revision.ts \
    scripts/scenario-revision-task.ts scripts/fact-reachability.ts
  printf '%s\0' scripts/sandbox-scenario-revision.ts scripts/check-development-egress.mjs
} |
  tar --null -T - -cf - |
  tar -xf - -C "$destination/source"
