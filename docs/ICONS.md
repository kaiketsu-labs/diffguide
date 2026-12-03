# Icons

DiffGuide draws its own icons. Every icon lives in [`src/page/icons.ts`](../src/page/icons.ts); don't copy codicons or other icon sets into the extension.

## Style

- 16 × 16 viewBox. Keep shapes inside 1 to 15 so nothing touches the edge.
- Line icons use `line(...)`: 1.25 px strokes, round caps and joins, no fill. Use `solid` only for small dots and the stop square.
- Keep at least 1.5 px between an inner mark and its outline. A `!` or `?` must not touch its triangle or bubble.
- Filled shapes mean the agent. Only the Diff pair (`pair`, its poses `orb`, `orbAsleep`, `orbAway`, and the DiffGuide `mark`) uses `shape(...)`: rounded bars with the eyes cut out as holes, drawn with `box` and `hole` so the holes survive the icon font. No other icon borrows that look.
- Draw in `currentColor`. Color comes from the surrounding CSS (`color:`), never from the icon. Agent jade comes from the agent button or chip.
- Agent actions use the plain line icon for the action; the agent's jade color, not a badge, marks them as the agent's. Off a green agent button, add the `agent-icon` class so the icon takes that color. Ask is `ask`, Implement `implement`, Draft reply `edit`, Fix conflicts `merge`, the Guide `guide`, Review `search`.
- Text buttons get their icon from `labelIcons` in `webview/overview.ts`, keyed by the label's first words. Add a label there when you add a button.
- Name icons after what they mean (`hidden`, `reaction`), not after their shape.

The GitHub mark is the one exception: it is GitHub's logo, kept as GitHub draws it.

## Add an icon

1. Sketch it in `.diffguide-sketches/` (ignored by git): an HTML page with two to four options next to the icons it sits beside, in both themes, at 16 px and zoomed on a pixel grid. Confirm the pick with the user before writing code.
2. Add it to `icons` in `src/page/icons.ts`, with `line(...)` and the shared parts (`ring`, `bubble`, `tray`) where they fit.
3. Use it in a webview: `icons.<name>` in page HTML (`pullRequestOverview.ts`) or `icon(icons.<name>)` in the page script (`webview/overview.ts`). Size it with CSS width and height; 16 px for buttons and tabs, 14 px in dense rows.

## Native VS Code surfaces

Menus, view titles, tree rows and the status bar can't show SVG strings. They use the icon font `resources/diffguide-icons-<hash>.woff`, built from the same `src/page/icons.ts`. The hash changes with the icons, because VS Code caches an icon font by its path.

1. Add the icon's name to the end of `native` in `scripts/icons.mjs`. Don't reorder the list: each icon keeps its code point.
2. Run `npm run icons`. It needs `uv`. It rebuilds the font and rewrites `contributes.icons` in `package.json`.
3. Refer to it as `$(diffguide-<name>)` in `package.json` and status bar text, or `new vscode.ThemeIcon('diffguide-<name>')` in code. `orbAsleep` becomes `diffguide-orb-asleep`.
4. Commit the font and `package.json` together. The script deletes the old font.

Native surfaces that show our icons beside codicons look patched. Where a view title or menu mixes both, draw the standard ones too, as the Pull Requests view does for search, filter and refresh.

## Check

Render the page in headless Chromium with the user's theme colors, as in [AGENTS.md](../AGENTS.md). Look at each new icon at 1× and 2×, in light and dark. For native icons, reload VS Code after installing and look at the menu, tree or status bar itself.
