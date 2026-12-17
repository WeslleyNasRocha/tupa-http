---
name: Tupã HTTP
description: A lab notebook inside the VS Code editor. The user's theme is the palette.
colors:
  canvas: "var(--vscode-editor-background, #1e1e1e)"
  surface: "var(--vscode-sideBar-background, #252526)"
  tabs: "var(--vscode-editorGroupHeader-tabsBackground, #252526)"
  elevated: "var(--vscode-editorWidget-background, #2d2d30)"
  ink: "var(--vscode-editor-foreground, #cccccc)"
  muted: "var(--vscode-descriptionForeground, #8b949e)"
  border: "var(--vscode-panel-border, rgba(128, 128, 128, 0.3))"
  widget-border: "var(--vscode-widget-border, rgba(128, 128, 128, 0.35))"
  input-bg: "var(--vscode-input-background, #3c3c3c)"
  input-border: "var(--vscode-input-border, rgba(128, 128, 128, 0.35))"
  input-ink: "var(--vscode-input-foreground, #cccccc)"
  placeholder: "var(--vscode-input-placeholderForeground, #888888)"
  focus: "var(--vscode-focusBorder, #007fd4)"
  action: "var(--vscode-button-background, #0e639c)"
  action-hover: "var(--vscode-button-hoverBackground, #1177bb)"
  action-ink: "var(--vscode-button-foreground, #ffffff)"
  action-secondary: "var(--vscode-button-secondaryBackground, #3a3d41)"
  action-secondary-hover: "var(--vscode-button-secondaryHoverBackground, #45494e)"
  action-secondary-ink: "var(--vscode-button-secondaryForeground, #ffffff)"
  hover: "var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.14))"
  selection: "var(--vscode-list-activeSelectionBackground, rgba(0, 127, 212, 0.25))"
  badge: "var(--vscode-badge-background, #4d4d4d)"
  badge-ink: "var(--vscode-badge-foreground, #ffffff)"
  pass: "var(--vscode-testing-iconPassed, var(--vscode-charts-green, #3fb950))"
  fail: "var(--vscode-testing-iconFailed, var(--vscode-editorError-foreground, #f85149))"
  caution: "var(--vscode-editorWarning-foreground, var(--vscode-charts-orange, #d29922))"
  info: "var(--vscode-charts-blue, var(--vscode-textLink-foreground, #58a6ff))"
  link: "var(--vscode-textLink-foreground, #3794ff)"
typography:
  body:
    fontFamily: "var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif)"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
  title:
    fontFamily: "var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif)"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.4
  label:
    fontFamily: "var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif)"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.4
  code:
    fontFamily: "var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  control: "3px"
  float: "4px"
  pill: "8px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.action-ink}"
    typography: "{typography.title}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "30px"
  button-primary-hover:
    backgroundColor: "{colors.action-hover}"
    textColor: "{colors.action-ink}"
    rounded: "{rounded.control}"
    height: "30px"
  button-secondary:
    backgroundColor: "{colors.action-secondary}"
    textColor: "{colors.action-secondary-ink}"
    typography: "{typography.title}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "30px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 8px"
    height: "26px"
  button-danger:
    backgroundColor: "{colors.fail}"
    textColor: "{colors.action-ink}"
    rounded: "{rounded.control}"
    height: "30px"
  input:
    backgroundColor: "{colors.input-bg}"
    textColor: "{colors.input-ink}"
    typography: "{typography.code}"
    rounded: "{rounded.control}"
    padding: "0 8px"
    height: "30px"
  input-focus:
    backgroundColor: "{colors.input-bg}"
    textColor: "{colors.input-ink}"
    rounded: "{rounded.control}"
    height: "30px"
  tab:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.title}"
    padding: "0 10px"
    height: "32px"
  tab-active:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.title}"
    height: "32px"
  badge:
    backgroundColor: "{colors.badge}"
    textColor: "{colors.badge-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "1px 5px"
  banner:
    backgroundColor: "{colors.elevated}"
    textColor: "{colors.ink}"
    rounded: "{rounded.float}"
    padding: "8px 10px"
---

# Design System: Tupã HTTP

## Overview

**Creative North Star: "The Lab Notebook"**

The panel is a lab notebook kept inside the editor, not a product window beside it. The page is dense and annotated. Method, URL, variables, and status are the notes. The voice is a workbench notebook: calm, technical, no marketing.

The notebook does not bring its own paper. Color, type, and focus come from the active VS Code theme through `--tupa-*` aliases of `--vscode-*`. The dark values in `src/webview/styles/theme.css` are fallbacks for a missing theme variable. They are not a brand palette.

Resting surfaces are flat. A shadow appears only when a menu or a value preview floats. Controls are marked by weight, a 1px border, and status color, not by lift. "Tactile and marked" is the confirmed intent. It is not a second chrome, and it is not in the CSS as extra weight or shadow. Do not invent that.

**Key Characteristics:**

- Inherits the user's VS Code theme
- Mono for values, the editor UI font for chrome
- 3px controls, 13px body, 12px actions
- Flat at rest; shadow only on floats
- Status, focus, and selection are the marks

## Colors

The palette is the user's theme. Each token is a `--vscode-*` alias. High contrast (`body.vscode-high-contrast`) replaces panel and input borders with `--vscode-contrastBorder`.

### Primary

- **Action** (`colors.action`): the one filled control. Send, Save, and the default button. Hover swaps to `colors.action-hover`. Label is `colors.action-ink`.
- **Focus** (`colors.focus`): the 1px keyboard ring (`outline-offset: -1px`) and the 2px underline of the active tab. Also the splitter while dragging.

### Secondary

- **Secondary action** (`colors.action-secondary`): the bordered button. Hover is `colors.action-secondary-hover`. It must not compete with Action.

### Tertiary

- **Pass** (`colors.pass`): a resolved path param and a passing status. Not a decoration.
- **Fail** (`colors.fail`): the danger button and error banners. Danger button text is hardcoded `#ffffff` in `app.css`, not `colors.action-ink`.
- **Caution** (`colors.caution`): the dirty dot and an unresolved `{{var}}` (wavy underline).
- **Info** (`colors.info`) and **Link** (`colors.link`): informational token color and text buttons. Do not use Link as a second Action.

### Neutral

- **Canvas** (`colors.canvas`): the page.
- **Surface** (`colors.surface`) and **Tabs** (`colors.tabs`): the top bar and the tab strip.
- **Elevated** (`colors.elevated`): floats, banners, and the environment pill. Elevation here is a theme surface, not a shadow.
- **Ink** (`colors.ink`) and **Muted** (`colors.muted`): primary text and secondary text.
- **Border** (`colors.border`) and **Widget border** (`colors.widget-border`): rules and float edges.
- **Input** (`colors.input-bg`, `colors.input-border`, `colors.input-ink`, `colors.placeholder`): fields.
- **Hover** (`colors.hover`) and **Selection** (`colors.selection`): list and menu rows.
- **Badge** (`colors.badge`, `colors.badge-ink`): scope labels and tab counts.

**The Theme Wins Rule.** A new screen uses an existing `--tupa-*` alias or adds one that points at a `--vscode-*` token. It does not hardcode a brand color over the theme.

## Typography

**Display Font:** none. There is no display size.
**Body Font:** the VS Code UI font (`typography.body`)
**Label/Mono Font:** the VS Code editor font (`typography.code`) for anything that is a value: URL, variable, header, body.

**Character:** Chrome is the editor's UI face. Notes are mono. The pairing is borrowed, not chosen.

### Hierarchy

- **Title** (600, 12px, 1.4): buttons and tabs. Active tab stays 12px and goes to 600. There is no larger title scale in the stylesheet. A 15px inline panel title is a one-off, not a token.
- **Body** (400, 13px, 1.4): the page. Set on `body` in `theme.css`.
- **Label** (400, 11px): environment pill, section labels, autocomplete values. Scope badges drop to 10px uppercase.
- **Code** (400, editor font size, default 13px): values. Method select is the exception: mono, 700, 12px.

**The Value Is Mono Rule.** If the user might copy it or interpolate it, set it in `typography.code`. Chrome labels stay in the UI font.

## Layout

The shell is a column that fills the webview (`width` and `height` 100%, `overflow: hidden`). There is no breakpoint and no page grid. The editor pane is the container.

Rhythm, observed, not tokenized: 4px splitters, 6px top-bar gap, 8px by 10px top-bar padding, 10px tab-body padding and gap, 16px on a few empty-state blocks. Do not introduce a new spacing scale. Reuse 4, 6, 8, or 10.

The request page is a top bar, then a split pane (4px splitter), then tabs (32px) over a scrolling body. Trees live in the VS Code sidebar, not in this stylesheet.

## Elevation & Depth

Flat at rest. Depth is a theme surface change (`colors.elevated` on `colors.canvas`) plus a 1px border. Shadows are only for things that float above the page.

### Shadow Vocabulary

- **Menu** (`box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35)`): autocomplete.
- **Preview** (`box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35)`): variable hover popover.

Both sit on `colors.elevated` with `colors.widget-border` and `rounded.float`.

**The Flat Rest Rule.** Buttons, tables, banners, and the top bar cast no shadow. If it is not a float, it does not lift.

## Shapes

Controls are slightly squared (3px). Floats and banners are 4px. The tab count is the only pill (8px). The dirty indicator is a 7px circle. No other radii.

Borders are 1px. The active tab uses a 2px bottom border in `colors.focus` instead of a filled shape.

## Components

Marked, not lifted. Weight, border, and status color do the marking. Do not add shadow or a private palette to make a control feel tactile.

### Buttons

- **Shape:** slightly squared (`rounded.control`), 30px tall, 12px, weight 600.
- **Primary:** `colors.action` / `colors.action-ink`, padding `0 12px`, border transparent.
- **Hover / Focus:** hover swaps the fill to `colors.action-hover`. Focus is the global 1px `colors.focus` ring, inset. Disabled is opacity 0.55. No transform.
- **Secondary:** `colors.action-secondary` with a `colors.border` stroke.
- **Ghost:** transparent, 26px, padding `0 8px`. Hover fills with `colors.hover`.
- **Danger:** `colors.fail` fill, `#ffffff` text.
- **Small:** 24px, 11px, padding `0 8px`.

### Chips

- **Style:** scope badge is 10px uppercase, `colors.badge` / `colors.badge-ink`, `rounded.control`, padding `1px 5px`.
- **State:** tab counts use the same colors at `rounded.pill`. The environment pill is a 30px bordered control on `colors.elevated`, 11px, not a badge.

### Cards / Containers

- **Corner Style:** `rounded.float` on banners.
- **Background:** `colors.elevated`.
- **Shadow Strategy:** none. Banners are not floats.
- **Border:** 1px `colors.border`. Warning and error banners change only the border color, to `colors.caution` or `colors.fail`.
- **Internal Padding:** `8px 10px`.

### Inputs / Fields

- **Style:** 30px, 1px `colors.input-border`, `colors.input-bg`, `rounded.control`, mono, padding `0 8px`.
- **Focus:** the field border becomes `colors.focus` (`:focus-within`). The global ring still applies to real inputs.
- **Error / Disabled:** an unresolved token is `colors.caution` with a wavy underline. A path param is `colors.pass` at weight 600. There is no separate error-border style on fields.

### Navigation

Tabs are a 32px strip on `colors.tabs`, gap 2px, padding `0 8px`. Idle tabs are `colors.muted` at weight 500. Hover and active use `colors.ink`. Active adds a 2px `colors.focus` underline and weight 600. There is no mobile treatment. The VS Code sidebar is the navigation outside this panel.

### Variable field

The signature control. A mono field paints `{{tokens}}` in a backdrop layer. The input text is transparent and the caret is `colors.input-ink`. Unresolved and path-param colors are the annotation. Autocomplete hangs 2px below, max-height 240px, and is the Menu shadow.

## Do's and Don'ts

### Do:

- **Do** route every color through a `--tupa-*` alias of a `--vscode-*` token.
- **Do** set copyable values in the editor mono face.
- **Do** mark pass, fail, caution, focus, and selection with the status tokens already defined.
- **Do** keep resting surfaces flat and controls at 3px / 30px unless the control is the 26px ghost or the 24px small button.
- **Do** keep high-contrast borders on `--vscode-contrastBorder`.

### Don't:

- **Don't** hardcode a brand palette over the active theme. The dark fallbacks are not the brand.
- **Don't** restyle the webview into a standalone client with its own window chrome.
- **Don't** put a drop shadow on a button, table, banner, or top bar.
- **Don't** invent a display type size, a new radius, or a thunder / lightning motif from the product name.
- **Don't** treat "tactile and marked" as permission to add weight, lift, or a second accent. Mark with the tokens that already exist.
