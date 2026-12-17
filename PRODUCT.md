# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The only designed surface is the VS Code webview. There is no standalone app and no product website. The CLI is headless.

## Users

API developers working in VS Code. They open Tupã HTTP to build, debug, and version HTTP and API requests without leaving the editor.

The `tupa` CLI is the same engine in the terminal and in CI. It is not a second audience.

## Product Purpose

A local-first HTTP and API client inside VS Code, with a headless CLI that runs the same collections, environments, scripts, and assertions.

Success means the developer can do the API work in the editor, keep it in Git, and run it in CI without an account or a separate cloud client.

## Positioning

Local-first, no mandatory account, no telemetry, Git-friendly storage, and one engine in the editor and the CLI.

A cloud client, or one that requires an account, would not be Tupã HTTP. A neighboring tool that syncs through its own cloud cannot truthfully copy this.

## Operating Context

- VS Code `^1.90`, extension webview panels, and the collections / environments / history trees.
- Optional workspace storage in `.tupa-http/`, one JSON file per request, meant to be committed. `local.env.json` stays gitignored.
- Linked `.env` files, collection variables, and named / local / global environments.
- Import from cURL, Postman, OpenAPI, Insomnia, and Hoppscotch. Re-sync an OpenAPI spec that was imported from a URL.
- Companion CLI `tupa` (`dist/cli.js`) for the terminal and CI, with HTML, JSON, CSV, and JUnit reports.

## Capabilities and Constraints

Confirmed and binding:

- Collections, folders, and requests inherit `baseUrl`, auth, headers, assertions, scripts, chains, and docs.
- Environments and `{{var}}` interpolation. Secrets stay on the machine (VS Code `SecretStorage`; optional AES-256-GCM). No telemetry.
- Declarative assertions and extractions first. Sandboxed `tupa` scripts are the escape hatch, not the default.
- The editor and the CLI run the same engine.

Out of scope unless explicitly reopened: a native app, a hosted sync service, a required account, telemetry, and a marketing site as a product surface.

Open: whether a linked local OpenAPI file should auto-sync. Manual URL re-sync already exists.

## Brand Commitments

The name is **Tupã HTTP**, after Tupã, the Tupi-Guarani spirit of thunder and lightning. Publisher: Ueslu. License: MIT.

Logo: `media/icons/tupa-logo.png`.

No visual system is committed here. Do not invent one from the name.

## Evidence on Hand

- Product copy and feature contract: `README.md`
- Behavior spec: `docs/spec/SPEC.md`
- Release notes: `CHANGELOG.md`
- Logo: `media/icons/tupa-logo.png`

No testimonials, customer logos, benchmarks, or pricing. Do not fabricate them.

## Product Principles

1. Stay in the editor. The work happens in the VS Code webview. Do not design a second app.
2. Local and private by default. No account, no telemetry, secrets on the machine.
3. Git is the collaboration layer. Collections are files a teammate can diff.
4. One engine. What runs in the panel runs in `tupa`.
5. Scriptless first. Assertions, extractions, and chains work without code. Scripting is the escape hatch.
