# Corkboard

Open **Corkboards** in the main navigation, or visit `/corkboard`. The dashboard matches the papers collection: named cards, card/connection counts, updated dates, name search, and sorting by name or recent updates.

## Your corkboard collection

- Select **New corkboard**, enter a name, and choose **Create corkboard** to open a blank board. Each board has its own URL at `/corkboard/<id>` and its own browser draft.
- Select a board card to edit it (or view it when signed out). Rename it using **Board name** in the editor, then **Save to website** to update its dashboard name and published content.
- The back arrow beside the board name returns to the dashboard. Browser drafts are retained when moving between boards; unpublished changes still need **Save to website** to appear on other devices.
- The original saved board remains at `/corkboard/default`. An original browser-only draft also appears on the dashboard in that browser. New boards never import that draft automatically. Existing `/corkboard?view=public` links redirect to the original public board.

## Saving to the website

- Visitors see the published board without signing in, including images, writing, pins and threads. Pan or zoom to explore; select a card or choose **Read all cards** to read its complete text, equations, embedded images and source link.
- Sign in with the existing owner password to edit. Creating a named board adds it to the public collection. Subsequent changes remain a browser draft until you select **Save to website**. That action makes the entire board public at its individual URL. **View published board** previews what visitors see, excluding unsaved edits.
- To migrate an existing board, use the original browser or **Import** a corkboard JSON backup, then **Save to website**. The original browser-only IndexedDB record is retained. New drafts use a separate record. A draft based on an older website revision is offered for explicit recovery, never silently published.
- If another tab saves first, your save is rejected and your draft remains available. Export your draft, reload the current website board, and import the backup if you intend to replace it. A failed network request leaves the previous website version intact.
- Hosted boards are limited to 20 MB of JSON, including embedded image data. Larger local backups remain importable and exportable; reduce image sizes before publishing. Public reading does not write browser drafts or change the saved board.

### Deployment

1. Apply `supabase/migrations/0005_corkboard.sql` if not already applied, then `supabase/migrations/0006_corkboard_collection.sql` to the existing Supabase project before deploying. The collection migration expands the existing table in place, preserves the original board and backup, adds lightweight dashboard summaries, and adds an atomic save function for individual boards. Existing library and quiz tables are untouched.
2. Deploy the app with its existing `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `LABBOOK_ADMIN_PASSWORD` secrets. No new storage service or public database key is required.
3. Open `/corkboard`, sign in, select or create a board, import a JSON backup if needed, and choose **Save to website**. Verify the board's individual URL in a signed-out browser.

The database stores each public board and its previous version. Owner-only writes use the existing session and same-origin checks, bounded streaming JSON validation, and a separate atomic revision check for each board. Anonymous and authenticated Supabase clients cannot access the table or RPC directly; public reads go through SvelteKit. Individual pages include board contents in server-rendered HTML; the dashboard fetches only summaries, not embedded images.

Loopback Vite development preserves the original `.labbook/corkboard/state.json` and `previous.json`. New boards use `.labbook/corkboard/<id>/state.json` and `previous.json`, independently of the local papers/concepts library. Production always uses Supabase. Run `yarn test:corkboard:e2e` for the collection, editor and publishing checks; its development server stores fixtures in `.labbook/corkboard-publish-tests`, not the regular notebook.

## Editing

- Place sticky notes, writing cards, and PNG/JPEG/WebP images. The former Paper tool is now **Write**; cards no longer display a “Paper / link” badge or an empty-body prompt.
- Choose **Write** to start writing directly on a resizable card. Double-click any note or writing card (or focus it and press Enter) to edit its title and body in place. Content saves automatically; **Done**, Escape, or choosing another tool finishes editing. The right-side content editor is only used for image details.
- Writing uses the same Markdown and LaTeX renderer as paper/concept notes: headings, bold, code, lists, links, `$…$` inline math, and `$$…$$` display equations. **Split** shows a live preview; **Read** shows the rendered content. The **Equation** menu inserts equation, fraction, sum, matrix, and loss templates. **Ctrl+B** formats bold text; Enter continues lists. Text selection and native text undo work inside the editor.
- Use **Insert image** or paste an image into the writing area to embed it. Embedded images are saved with their card and included in backups (up to 20 per card). Use the color menu to change the card's paper. Existing paper URLs are retained and can still be opened from the board toolbar.
- While writing, drag the small move handle at the card's top left to reposition it, or use the bottom-right resize handle. Both handles also work with arrow keys. Writing cards open within the visible board on narrow screens; Split stacks the editor and preview on smaller cards.
- Copy an image or screenshot, then press **Ctrl+V** (**⌘V** on Mac) on the board to pin it at the center of the current view. Pasted images support undo, autosave, and JSON backups. Pasting into a text field keeps normal text editing behavior.
- Drag cards; double-click or press Enter on a focused card to edit. Selected cards have a resize handle; focus the handle and use arrow keys to resize with the keyboard.
- In **Select**, drag across empty cork to draw a selection box. Cards touched by the box are selected; hold **Shift** to add to the current selection. **Ctrl+A** (**⌘A** on Mac) selects every card. Drag any selected card or the selection label to move just those cards together, or drag the selection's outer corner to scale their sizes and spacing together. Shift-click adds or removes cards; Escape clears the selection. Arrow keys move the selection; focus the group resize handle and use arrow keys to resize. Text fields retain normal Ctrl+A behavior.
- Note titles and bodies can be empty. Empty fields stay blank on the corkboard; double-click the note or press Enter to edit it.
- In an image's editor, uncheck **Show border and title** to display only the image. The title and description are preserved, and the frame can be restored at any time. Pin visibility is a separate setting.
- To remove an image's red pin, double-click the image, uncheck **Show red pin**, and choose **Save details**. Recheck it to restore the pin. Existing threads stay attached; hidden pins appear temporarily when using the Thread tool or connecting from another pin. This setting supports undo, autosave, and backups.
- A card can hold multiple red pins. In **Thread** (`C`), click anywhere on a card to place a pin, then click another card to place and connect its endpoint, or click an existing pin to reuse it. You can also select a card and use **Add pin to selected card** in the upper toolbar. A pin can connect to several other pins, including pins on the same card.
- Click an existing thread with the Thread tool to insert a shared junction; connect it to another pin or thread to branch the network. Clicking empty cork places a freestanding pin. You can also drag from a pin to another pin, a card, or a thread in Thread mode. Escape cancels the pending connection.
- In **Select**, drag a red pin to reposition it. Card pins stay attached at their relative position when the card moves or resizes, and connected threads follow them. Focus a pin and use arrow keys for precise positioning. Click two pins to connect them. Select a thread to delete it; click an added pin and press Delete to remove it and its connections.
- Drag with the **right or middle mouse button** to pan over cork, cards, pins, or threads. Right-drag also works over selection handles and temporarily pans in any tool without changing the selection. You can also use **Hand** or hold **Space** while dragging. Scroll to zoom, or use the zoom controls. `1` fits all cards. The browser context menu remains available in text fields and toolbars.
- `V`: select; `H`, then arrow keys: pan the canvas; `N`, then `Enter`: place a note at the center; `C`: thread. Arrow keys move a focused card, with Shift for larger movement or panning steps. Focus a pin and press Enter, then focus another pin and press Enter to connect them.
- Undo/redo covers content, movement, resizing, pins, thread junctions, deletion, and imports. Deleting a card also removes its attached pins and their threads. Duplicating a card copies its pin positions with new identities, leaving existing connections on the original card.
- Draft content and viewport are saved in IndexedDB on the current browser and origin. **Save to website** publishes a snapshot shared across devices; this is not simultaneous live collaboration.
- Export downloads a JSON backup including images, card positions and sizes, red threads, and the viewport. Import validates a backup and restores it exactly; Undo restores the prior board. Use Fit if you import onto a differently sized screen. Invalid files leave the current board unchanged. Browser data clearing removes the local board, so keep exports for backups.
- Existing version-1 boards and backups remain supported without conversion. Additional pins are saved in the optional `pins` collection; thread endpoints identify either an original card pin or an added pin. Attached pins use relative card coordinates; freestanding junctions use board coordinates.

## Design scope

The cork material, paper colors, red threads, and handwritten notes are specific to this route. Controls and writing cards retain the app's typography; the shared navigation keeps its Labbook identity. The board fills the space below the navigation and remains light in either app theme. Notes and writing cards are edited on the board; image details use a bottom sheet on phones. The zoom controls sit above the creation toolbar. The existing global design files are preserved.

## Reference assets

At the user's request, the cork texture and red pin artwork were sourced from the supplied reference, https://board.atrioc.biz/, on 2026-11-19. The application logic is implemented in Svelte; the tldraw SDK is not bundled.

| Local asset                 | Reference URL                                           |
| --------------------------- | ------------------------------------------------------- |
| `static/corkboard/cork.png` | https://board.atrioc.biz/assets/cork-C0z_tLWT.png       |
| `static/corkboard/pin.png`  | https://board.atrioc.biz/assets/pin-placed-ZOioYaNS.png |

Source provenance is also embedded in each shipping PNG. The reference does not expose licensing information for these two assets. Preserve their recorded source when distributing them.
