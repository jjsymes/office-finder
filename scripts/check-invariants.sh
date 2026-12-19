#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

failures=0

fail() {
  local location="$1"
  local problem="$2"
  local fix="$3"
  printf '%s: %s. Fix: %s\n' "$location" "$problem" "$fix" >&2
  failures=$((failures + 1))
}

# 1. AGENTS.md symlink -> CLAUDE.md
if [ ! -f "CLAUDE.md" ]; then
  fail "CLAUDE.md:1" "Missing canonical CLAUDE.md" "Create CLAUDE.md in the repository root."
fi
if [ ! -L "AGENTS.md" ]; then
  fail "AGENTS.md:1" "AGENTS.md must be a symlink pointing to CLAUDE.md" "Run: ln -sf CLAUDE.md AGENTS.md"
else
  target="$(readlink AGENTS.md)"
  if [ "$target" != "CLAUDE.md" ]; then
    fail "AGENTS.md:1" "AGENTS.md points to '$target' instead of 'CLAUDE.md'" "Run: ln -sf CLAUDE.md AGENTS.md"
  fi
fi

# Collect all TypeScript files under src/
src_files=()
while IFS= read -r file; do
  src_files+=("$file")
done < <(find src -type f -name '*.ts' | sort)

# 2, 4, 5. Layer import boundaries, relative .js extensions, and no node:* imports
for file in "${src_files[@]}"; do
  layer="${file#src/}"
  layer="${layer%%/*}"

  while IFS='|' read -r line_no specifier; do
    [ -z "$line_no" ] && continue

    # 5. No node:* imports in src/
    case "$specifier" in
      node:*)
        fail "${file}:${line_no}" "Disallowed Node.js import '$specifier' in extension source" "Use Web or Chrome APIs or pure TypeScript instead of Node built-ins."
        ;;
    esac

    # 4. All relative imports must end with .js
    case "$specifier" in
      ./*|../*)
        case "$specifier" in
          *.js) ;;
          *)
            fail "${file}:${line_no}" "Relative import '$specifier' is missing a .js extension (required by Chrome's ESM loader)" "Append '.js' to the import path."
            ;;
        esac
        ;;
    esac

    # 2. Inward-pointing layer boundaries
    forbidden=""
    case "$layer" in
      core|shared)
        forbidden="sources|extract|background|popup|options"
        ;;
      sources)
        forbidden="extract|background|popup|options"
        ;;
      extract)
        forbidden="sources|background|popup|options"
        ;;
      background)
        forbidden="popup|options"
        ;;
    esac

    if [ -n "$forbidden" ]; then
      if printf '%s\n' "$specifier" | grep -Eq "^(\.\./)+(${forbidden})(/|$)"; then
        fail "${file}:${line_no}" "Layer violation: src/${layer}/ must not import '$specifier'" "Move shared types/logic inward to src/core/ or src/shared/, or inject the dependency from an outer shell."
      fi
    fi
  done < <(
    awk '
      {
        line = $0
        sub(/\/\/.*/, "", line)
        while (match(line, /(from[[:space:]]+|^[[:space:]]*import[[:space:]]+|import\()[[:space:]]*["'\''][^"'\'']+["'\'']/)) {
          segment = substr(line, RSTART, RLENGTH)
          if (match(segment, /["'\''][^"'\'']+["'\'']/)) {
            spec = substr(segment, RSTART + 1, RLENGTH - 2)
            printf "%d|%s\n", NR, spec
          }
          line = substr(line, RSTART + RLENGTH)
        }
      }
    ' "$file"
  )
done

# 3. src/extract/snapshot.ts must have zero runtime imports (only import type allowed)
SNAPSHOT_FILE="src/extract/snapshot.ts"
if [ ! -f "$SNAPSHOT_FILE" ]; then
  fail "${SNAPSHOT_FILE}:1" "Missing snapshot extractor" "Restore ${SNAPSHOT_FILE}."
else
  while IFS='|' read -r line_no text; do
    [ -z "$line_no" ] && continue
    fail "${SNAPSHOT_FILE}:${line_no}" "Runtime import found in collectPageSnapshot module ('$text')" "Keep collectPageSnapshot 100% self-contained for chrome.scripting.executeScript; use 'import type' only."
  done < <(
    awk '
      {
        line = $0
        sub(/\/\/.*/, "", line)
        if (line ~ /^[[:space:]]*import([[:space:]]|\{|\*)/ && line !~ /^[[:space:]]*import[[:space:]]+type([[:space:]]|\{)/) {
          gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
          printf "%d|%s\n", NR, line
        } else if (line ~ /(^|[^[:alnum:]_$])(require|import)[[:space:]]*\(/) {
          gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
          printf "%d|%s\n", NR, line
        }
      }
    ' "$SNAPSHOT_FILE"
  )
fi

# 6. No 127.0.0.1 or serve-ai references in manifest.json or src/
while IFS=: read -r match_file line_no rest; do
  [ -z "$match_file" ] && continue
  fail "${match_file}:${line_no}" "Forbidden local-server reference ('$rest')" "Remove 127.0.0.1 and serve-ai references; AI research runs directly from the MV3 service worker."
done < <(grep -rnE '127\.0\.0\.1|serve-ai' manifest.json src || true)

# 7. icons/ contains only the four manifest icons
expected_icons="icon16.png icon32.png icon48.png icon128.png"
for icon in $expected_icons; do
  if [ ! -f "icons/${icon}" ]; then
    fail "icons/${icon}:1" "Missing required manifest icon icons/${icon}" "Run 'make icons' to regenerate the four manifest PNG icons."
  fi
done

if [ -d "icons" ]; then
  while IFS= read -r entry; do
    base="$(basename "$entry")"
    case " $expected_icons " in
      *" $base "*) ;;
      *)
        fail "${entry}:1" "Unexpected file in icons/: ${base}" "Remove '${entry}' so icons/ contains only icon16.png, icon32.png, icon48.png, and icon128.png."
        ;;
    esac
  done < <(find icons -mindepth 1 -maxdepth 1 | sort)
else
  fail "icons:1" "Missing icons/ directory" "Run 'make icons' to create icons/ with the four manifest PNG icons."
fi

if [ "$failures" -gt 0 ]; then
  printf 'Invariant check failed with %d error(s).\n' "$failures" >&2
  exit 1
fi
