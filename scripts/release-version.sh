#!/usr/bin/env bash
# Prints the npm version for a release tag: v1.2.3 -> 1.2.3, v1.2.3-beta.1 -> 1.2.3-beta.1.
set -euo pipefail

tag="${1:-}"
number='(0|[1-9][0-9]*)'
identifier='(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)'
pattern="^v${number}\.${number}\.${number}(-${identifier}(\.${identifier})*)?$"

if [[ ! "$tag" =~ $pattern ]]; then
  echo "::error::Release tag '${tag}' must look like v1.2.3 or v1.2.3-beta.1." >&2
  exit 1
fi

echo "${tag#v}"
