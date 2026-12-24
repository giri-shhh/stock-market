# Repository Guidelines

Use the relevant section of the [project reference](PROJECT-REFERENCE.md) to find entry points, data contracts, and focused checks before changing either application.

## Project Structure

- `order-flow/` contains the React, TypeScript, and Vite app. Look in `src/components/` for reusable UI, `src/features/` for screens and domain logic, and `src/hooks/`, `src/lib/`, and `src/utils/` for shared code. Styles live in `src/styles/`. Assets live in `src/assets/` and `public/`. The Node service and providers are in `server/`, development and data tools in `scripts/`, and replay data in `data/`.
- `trading/` contains the Java 21 Spring Boot service. Application code is under `src/main/java/com/markews/`, resources under `src/main/resources/`, and tests under `src/test/java/`.

## Build, Test, and Development

Run commands from the relevant project directory.

- **`order-flow/` (Node 22.18+)** — Run `npm install` to install dependencies and `npm run dev` to start Vite and the demo API. Use `npm run dev:archive` or `npm run dev:recorded` for replay. Run `npm run build` to type-check and bundle the app, `npm test` to run Vitest, and `npm run lint` to check client code with ESLint.
- **`trading/` (JDK 21)** — Use `.\gradlew.bat bootRun` to start the service, `.\gradlew.bat test` to run tests, and `.\gradlew.bat build` to check and package it.

## Coding Style and Naming

Follow `order-flow/.editorconfig` for UTF-8, LF endings, two-space indentation, and a final newline. Write client code in TypeScript/TSX and Node code in ESM JavaScript. Use PascalCase for React components and camelCase for functions and utilities. Match nearby Java formatting and package conventions under `com.markews`.

## Testing

Add or update tests for changed behavior and run the relevant suite. Colocate app tests as `*.test.ts` or `*.test.tsx`. UI tests use Testing Library and jsdom with Vitest. Put Java tests in the corresponding package under `src/test/java/` and run them through JUnit Platform. The build configurations set no coverage minimum.

## Commits and Pull Requests

Use concise, action-oriented commit subjects, such as `Add a media kit`. Explain what changed and why in the PR, link related issues, and list the checks run. Include light and dark screenshots for visual changes. For Order Flow PRs, also run `npm audit`. Include `npm run check:provider` output for provider changes, with `MF_PROVIDER` set to the provider name. Use `order-flow/.env.example` for configuration and keep credentials, personal data, and generated output out of commits.
