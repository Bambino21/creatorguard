# Copilot instructions

## Project
- This repository is `mi-primera-app`, an Angular 22 application using TypeScript.
- Application code and tests are under `src/`; the root component is `src/app/app.ts`, routes are in `src/app/app.routes.ts`, and application providers are in `src/app/app.config.ts`.
- Components use Angular's standalone style with explicit `imports` in `@Component`; follow the existing signal-based patterns where appropriate.

## Development
- Use the existing npm scripts: `npm start` to serve, `npm run build` to build, and `npm test` to run unit tests.
- Keep TypeScript and Angular compiler checks satisfied. Prefer typed APIs and avoid weakening compiler settings.
- Add or update focused tests in the relevant `*.spec.ts` file when changing behavior.
- Keep component templates and styles alongside their components, and use the existing global stylesheet only for app-wide styles.
- Follow the existing formatting and naming conventions; avoid adding dependencies unless the change requires them.
