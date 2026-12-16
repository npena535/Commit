# Commit engineering instructions

Read PRD.md and DESIGN.md. Inspect the existing tree and preserve unrelated work. Give a brief plan and carry out the requested milestone. The developer uses Windows, VS Code and a physical iPhone running Expo Go.

## First assignment — local vision prototype

Work under vision/. Build a small, reproducible Python experiment before starting mobile development. No cloud account, paid API, external photo uploads or native iOS build should be needed.

1. Inspect the climbing-specific models linked from PRD.md. Document source, licence, format and limitations of the selected model. Keep weights outside Git. Do not run untrusted pickle files or arbitrary remote scripts. Prefer a verified, compatible ONNX export. If no usable weights are available, implement and test an import path for recorded detections and clearly report what remains unverified.
2. Provide a local CLI that takes a photo and either model weights or a detections JSON file. Correct EXIF orientation. Preserve the original. Produce annotated preview images and JSON compatible with the PRD. Document the schema with example input and output. Make it easy to review individual proposed problems.
3. Use mask pixels for colour estimation when available. For boxes, sample the interior and flag likely background contamination. Account for low saturation, chalk and hue wraparound. Group candidates by colour and proximity. Flag ambiguous overlapping problems and shared volumes. Do not assume every hold of one colour belongs to one problem.
4. Include deterministic fixtures and automated tests for red hue wraparound, neutral holds, repeated colours, empty detections, invalid coordinates and upright normalized output. Provide a reproducible dependency file and Windows PowerShell examples. Test in the available environment.
5. If private photos and a working detector are available, run a local smoke test and report actual observations. Otherwise demonstrate the fixture path and identify exactly what is needed to validate detection. No fabricated metrics or claims of real inference. Record results in vision/README.md.

Stop after the prototype. Report files changed, tests run, limitations and the next practical experiment. Do not push, deploy or provision services unless asked.

## Later mobile work

Use mobile/ with Expo, TypeScript, Expo Router and SQLite. Follow DESIGN.md. Keep the vision adapter replaceable and allow manual corrections. Keep spoilers optional. A photo alone cannot establish optimal beta.
