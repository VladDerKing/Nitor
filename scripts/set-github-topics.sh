#!/usr/bin/env bash
# Sets the repo's GitHub topics. Topics drive GitHub search and the per-topic
# feeds, so they are what actually brings traffic — the README cannot set them.
#
# Needs the GitHub CLI, signed in:  gh auth login
# Usage:  ./scripts/set-github-topics.sh [owner/repo]
set -euo pipefail

REPO="${1:-VladDerK1ng/Nitor}"

# GitHub caps a repo at 20 topics. Ordered most searched first.
TOPICS=(
  discord
  nitro-sniper
  discord-nitro
  gift-sniper
  discord-automation
  discord-gateway
  selfbot
  electron
  electron-app
  react
  typescript
  desktop-app
  windows
  automation
  websocket
  proxy
  captcha-solver
  reverse-engineering
  educational
  security-research
)

args=()
for topic in "${TOPICS[@]}"; do
  args+=(-f "names[]=$topic")
done

gh api --method PUT "repos/$REPO/topics" "${args[@]}" >/dev/null
echo "Set ${#TOPICS[@]} topics on $REPO"
