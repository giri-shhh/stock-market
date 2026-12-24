# Repository Guidelines

## Project Structure

The browser app lives in `src/`: reusable UI is in `components/`, product screens and domain logic are in `features/`, shared hooks and utilities are in `hooks/`, `lib/`, and `utils/`, and styling is in `styles/`. Market-flow model tests sit beside their implementation under `src/features/market-flow/`. The ESM Node service and data providers are in `server/`; development, archive-fetching, and recording tools are in `scripts/`. Public static assets are in `public/`; docs, examples, and replay data are in `docs/`, `examples/`, and `data/`.

## Build, Test, and Development

Use Node 22.18 or newer. Run `npm install` to install dependencies, then `npm run dev` to start the demo server and Vite page locally. `npm run dev:archive` replays the latest available NSE archive session; `npm run dev:recorded` replays a recorded session. Use `npm run build` for the TypeScript check and production Vite build, `npm start` to serve the built app, `npm test` for Vitest, and `npm run lint` for ESLint. Before a PR, also run `npm audit`; provider changes should include `MF_PROVIDER=<name> npm run check:provider`.

## Style and Naming

Follow `.editorconfig`: UTF-8, LF endings, two spaces, and a final newline. The client uses TypeScript/TSX; the server and scripts use plain ESM JavaScript. Match nearby formatting and naming: React components use PascalCase, functions and files generally use camelCase, and tests use `.test.ts` or `.test.tsx`. Keep comments focused on why a decision is needed. `npm run lint` checks client source and flags unused imports.

## Testing

Tests use Vitest with Testing Library and jsdom for UI coverage. Add or update tests alongside affected code; market-flow model changes should include focused tests in `src/features/market-flow/`. Run the full suite with `npm test`. There is no stated coverage threshold; ensure relevant behavior is exercised, especially for model and provider changes.

## Commits and Pull Requests

Recent commits use short, descriptive summaries (for example, `Add a media kit`); keep commit subjects concise and action-oriented. PRs should explain **what changed** and **why**, list checks run, link related issues when applicable, and include light and dark screenshots for visual changes. Provider PRs should include the provider check output. Do not commit credentials or personal data.

## Security and Configuration

Copy settings from `.env.example` and keep secrets in environment variables. Never expose provider credentials or raw provider errors to the browser. The server should remain read-only (GET/HEAD) and validate inputs. Report vulnerabilities privately as described in `SECURITY.md`.
