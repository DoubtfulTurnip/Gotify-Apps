# Browser extension build instructions

For the native Android app, see [Android build and release gates](android/README.md). For independent versioning and signing, see [release guide](docs/RELEASING.md).

## Requirements

| Requirement | Version |
|---|---|
| Operating System | Windows, Linux, or macOS |
| Node.js | 26.x (the CI version; download: https://nodejs.org/) |
| npm | The version bundled with Node.js 26 |

## Steps

1. **Install dependencies (from the lockfile)**
   ```
   npm ci
   ```

2. **Build the extension and package the XPI**
   ```
   npm run build:xpi
   ```

The signed-ready XPI will be created at `dist/gotify-markdown.xpi`.

## What the build does

- `ng build --configuration production` — compiles TypeScript source and SCSS, bundles with webpack (Angular 21 via `@angular-builders/custom-webpack`), and outputs minified JS/CSS to `dist/gotify-ext/`
- `node build-xpi.js` — copies `src/manifest.prod.json` into the dist folder (with version substitution) and zips the result into `dist/gotify-markdown.xpi`

## Source layout

```
src/
  app/                  Angular application source (TypeScript)
  manifest.json         Development manifest
  manifest.prod.json    Production manifest (used in the XPI)
  ...
build-xpi.js            XPI packaging script
package.json            npm scripts and dependency declarations
angular.json            Angular CLI configuration
tsconfig*.json          TypeScript configuration
```

## Visual acceptance before releasing

Compile a production candidate **before** packaging it for release. Test the real built interface with the fictional data fixture, not personal notifications or an account token.

On the Ubuntu CI runner:

```sh
npm ci
npm test -- --watch=false --browsers=ChromeHeadless
npm run build:prod
bash e2e/verify-layout.sh
node build-xpi.js
```

The browser test renders the built interface in Firefox and Chromium, including compact and narrow toolbar sizes, a detached window, live resizing, dark/light themes, filters, expanded messages, the confirmation dialog, Settings and setup. It fails when controls extend outside the viewport, scroll containers grow horizontally, the local icon font is missing, or the detached window offers another pop-out. The application is served through intercepted synthetic requests; it never contacts a real Gotify server. Screenshots are stored in `artifacts/layout` and uploaded as short-lived CI artifacts. Inspect the screenshots yourself and fix any visual issues **before** merging a version change or submitting a signed release. Verify the actual toolbar popup in an isolated installed Firefox/LibreWolf profile where practical; a browser viewport fixture does not test browser chrome, OS scaling or extension permissions.

For local testing on other platforms, install the pinned test-only Python requirements in a virtual environment, install Playwright Firefox, and run `python e2e/layout_regression.py dist/gotify-ext firefox`. The script also supports Chromium and an optional path to an installed browser executable.

Mozilla static analysis may flag framework-internal HTML parsing: Angular uses an inert document for HTML sanitisation and Angular Material parses trusted SVG icon resources. These warnings require inspection; application content must still pass Angular sanitisation, and no warning suppression or sanitisation bypass is permitted.
