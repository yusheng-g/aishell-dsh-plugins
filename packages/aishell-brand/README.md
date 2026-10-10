# @huaweidevtools/aishell-dsh-brand

AI Shell brand reskin for DSH web. Replaces the default DeepSeek fish mark in the sidebar and blank-session hero with the AI Shell icon and wordmark, and shadows the browser/window product title at runtime.

## How it works

Registers occupants for three `single` brand slots:

- `sidebar.brand.mark` — the icon in the expanded sidebar brand row and collapsed rail
- `sidebar.brand.name` — the wordmark beside the expanded mark
- `conversation.hero.brand.mark` — the icon on the blank-session first screen

All three are `kind: 'single'` slots, so this plugin replaces whatever occupied them before. In a default (non-official) DSH build those slots are empty (the shell renders a fish fallback), so aishell-brand simply fills them. In an official build it overrides `ui-brand-official`.

SVG assets are inlined as CSS `background-image` data URIs via lightningcss CSS Modules — no runtime fetch, no flash of missing image.

## Window title shadow

The product title "DeepSeek Harness" is baked into the dsh tree at build time (`DSH_CLIENT_TITLE` → both the served `dsh-web-frontend/dist/index.html` and the ui-layout `DocumentTitle` component), and that tree is covered by the desktop-runtime digest — the asar shell-layer swap cannot reach it. The plugin therefore shadows the title at runtime (`src/client/title-shadow.ts`): an own `title` property on the document intercepts every write and rewrites the product name to "AI Shell" in flight, covering both the initial page title and the repeated writes `DocumentTitle` performs on each session/panel change. The Electron main process never calls `setTitle` on the main window, so the window title follows `document.title` and this single seam covers both.

Shadowing is a default, not a force: the effect's disposer removes the own property and restores the official title, so disabling the plugin returns the shell to its official behavior.

## Install

```sh
# Standalone:
dsh plugin --profile <name> add link:<repo>/packages/aishell-brand

# Or via the aishell-base bundle:
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base
```

## What it does NOT touch

- Navigation, settings, panels, conversation — only the three brand slots and the product title.
- DSH default plugins — no rows disabled.
- Session titles in the browser title — the part before the product name passes through unchanged.

## License

Apache License 2.0.
