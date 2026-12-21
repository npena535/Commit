# Commit

An iPhone app for reading indoor bouldering problems and practising moves.

This repository contains the product brief, visual system, the local vision prototype in `vision/` and the iPhone app in `mobile/` (Milestone 1: capture, correction, projects, attempts and notes).

## Try the vision prototype on your PC

In Git Bash, from the project folder:

```bash
./demo.sh
```

It sets up the Python environment if needed, starts the local server and opens the browser. Setup, the CLI, tests, results and limitations are in [vision/README.md](vision/README.md). The analysis contract shared with the app is in [contracts/](contracts/README.md).

## Try the app on your iPhone

The app saves problems from wall photos and logs attempts and notes. After a fall it gives a cue to try; it also gives hints on request, steps through a suggested beta, and records your own beta. Everything stays on the phone except photos you choose to analyse.

Run `./demo.sh --lan` in one Git Bash terminal, and `cd mobile && npx expo start` in another. Then scan the QR code with the iPhone Camera to open the app in Expo Go. Details, checks and what is not yet verified on a device are in [mobile/README.md](mobile/README.md).

## Start with Claude Code

Open the repository root and ask Claude Code to read CLAUDE.md, PRD.md and DESIGN.md and complete the first assignment. Use a single repository for vision/ and mobile/. Add private test photos to vision/photos/ locally. Never commit identifiable gym photos.

## Sequence

1. Test whether a real wall photo can be separated into editable problems.
2. Build the iPhone capture, selection and project flow against the tested data format.
3. Evaluate hints and movement sequences with climbers.

Keep real-world test results separate from fixture tests.
