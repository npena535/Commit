# Commit

An iPhone app for reading indoor bouldering problems and practising moves.

This starter contains the product brief, visual system and first engineering assignment. The local vision prototype is in `vision/`; the mobile app still needs implementation.

## Try the vision prototype on your PC

In Git Bash, from the project folder:

```bash
./demo.sh
```

It sets up the Python environment if needed, starts the local server and opens the browser. Setup, the CLI, tests, results and limitations are in [vision/README.md](vision/README.md). The analysis contract shared with the future app is in [contracts/](contracts/README.md).

## Start with Claude Code

Open the repository root and ask Claude Code to read CLAUDE.md, PRD.md and DESIGN.md and complete the first assignment. Use a single repository for vision/ and mobile/. Add private test photos to vision/photos/ locally. Never commit identifiable gym photos.

## Sequence

1. Test whether a real wall photo can be separated into editable problems.
2. Build the iPhone capture, selection and project flow against the tested data format.
3. Evaluate hints and movement sequences with climbers.

Keep real-world test results separate from fixture tests.
