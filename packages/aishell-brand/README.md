# @huaweidevtools/aishell-dsh-brand

AI Shell brand reskin for DSH web. Replaces the default DeepSeek fish mark in the sidebar and blank-session hero with the AI Shell icon and wordmark.

## How it works

Registers occupants for three `single` brand slots:

- `sidebar.brand.mark` — the icon in the expanded sidebar brand row and collapsed rail
- `sidebar.brand.name` — the wordmark beside the expanded mark
- `conversation.hero.brand.mark` — the icon on the blank-session first screen

All three are `kind: 'single'` slots, so this plugin replaces whatever occupied them before. In a default (non-official) DSH build those slots are empty (the shell renders a fish fallback), so aishell-brand simply fills them. In an official build it overrides `ui-brand-official`.

SVG assets are inlined as CSS `background-image` data URIs via lightningcss CSS Modules — no runtime fetch, no flash of missing image.

## Install

```sh
# Standalone:
dsh plugin --profile <name> add link:<repo>/packages/aishell-brand

# Or via the aishell-base bundle:
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base
```

## What it does NOT touch

- Navigation, settings, panels, conversation — only the three brand slots.
- DSH default plugins — no rows disabled.

## License

Apache License 2.0.
