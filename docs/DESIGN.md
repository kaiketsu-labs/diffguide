# Design

How DiffGuide's review page looks and behaves. Read this before building or redesigning any page surface, and check the change against it before handing over. Icons have their own guide: [ICONS.md](ICONS.md).

## Tokens

- Webview colors, type sizes, spacing and corners come from `src/page/designTokens.ts` as CSS custom properties (`--brand`, `--ink`, `--radius-md`). UI text sizes use `--text-*` and the heights of boxes holding a line of text use `--line-*`, so `diffGuide.fontSize` scales them; icons, spacing and the diff's code stay fixed. Use only those properties in webview CSS; change a value there, not at the use site.
- `src/page/webviewStyles.ts` holds the shared buttons (`primary`, `agent`, `quiet`, `small`), inputs, key caps and chips.
- Use clear system sans-serif fonts for extension UI and monospace fonts for code.

## Color

- Color names who is involved: `brand` is you and stays neutral (the theme's text color), `agent` jade is the coding agent and its Diff pair, `github` blue is GitHub. Everything else follows the VS Code theme.

## Popups and motion

- Every popup a click opens (menu, picker, confirm, form) goes through `src/page/webview/Menu.tsx`: `openMenu`, `openSearchMenu`, `openPanel` or `keptPanel`. Don't build one with the native `popover` attribute or hand-set `top`/`left`.
- Those popups carry the shared `.pop` class (`src/page/html.ts`). It grows the popup diagonally out of the corner next to its button: `transform-origin` is Base UI's `--transform-origin`, scale goes from 0.96 to 1 with a fade, 120 ms to open and a faster 90 ms to close. A new popup reuses `.pop`; it does not get its own timing.
- Respect `prefers-reduced-motion`: no transition then.
- A render scene opens each new popup with a `grows` step, which fails when the popup appears without the animation.

## Page widgets

- Page controls use the page's own menus (`.picker`, as on Labels and the Files filter) for choices, not native `<select>` or VS Code quick picks. Text fields keep the shared thin inset focus line from `webviewStyles`.
- Use our own page widgets wherever a page can host them: confirm in place (`askInline` row, or `askInMenu` under a button with no row), edit text in an inline form, pick from a `.picker` menu, report results in the page notice. A button that opens a form becomes that form's confirm button, as Merge does. Use VS Code modals, input boxes, quick picks and toasts only where no page is open, such as the sidebar, editor commands and setup, and for errors that must reach a closed page.

## Buttons and layout

- Give each action a distinct weight: one filled button per row (`agent` when it sends to the agent, `primary` otherwise), secondary buttons, text-only Cancel. Put status text left and buttons right, Cancel first and the filled button last. Align controls on one row height.
- Don't show hints for standard shortcuts such as ⌘/Ctrl+Enter.

## Icons

- Draw every new icon ourselves in `src/page/icons.ts`, following [ICONS.md](ICONS.md): 1.25 px line icons, filled shapes only for the Diff pair and the DiffGuide mark. Don't copy codicons or other icon sets. Native surfaces use the font `npm run icons` builds from the same file.

## Copy

- Keep UI copy short, in English, and actions self-explanatory. Leave existing German strings until asked.
- Name controls after existing ones that do the same thing; a checkbox that marks lines reviewed is "Viewed", like the file's.

## Process

- Before building a new or rearranged surface, sketch it as a rendered HTML mock in the user's theme colors, not ASCII in chat, and confirm terms with the user; "checkbox", "button" and "window" have been misread before.
- Repository illustrations use a neutral, clean style focused on reviewing code and collaborating with an agent, with concrete code and review examples.
