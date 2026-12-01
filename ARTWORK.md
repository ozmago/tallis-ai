# Tallis artwork

You may use and display the unchanged Tallis character and icons when you run Tallis, including on an internally modified installation. You may redistribute the unchanged graphics with Tallis source or binaries, including commercial copies. You may also keep the unmodified upstream artwork in the source tree of a modified or renamed fork. Keep this notice with copies of the artwork. Resizing and file-format conversion for ordinary display are allowed.

Use your own customer-facing name, logo and character when distributing a fork or offering a hosted service under an independent product identity. You may truthfully describe it as based on Tallis. The Tallis name, logo and character are reserved as brand identifiers. If you want to use an edited character, license the art separately or market a product as official Tallis, contact the maintainer listed in the README for permission.

These terms cover the artwork files listed below. The drawing coordinates, SVG strings and face shapes used by the renderer are in the listed artwork JSON. The JavaScript and TypeScript that load, render and animate them are covered by the software licenses in the repository. You may modify, host and redistribute the code under those licenses. Uses permitted by applicable law remain available.

## Files

| Artwork | Locations |
| --- | --- |
| Editable sources | `artwork/mark.svg`, `artwork/mark-monochrome.svg`, `artwork/character-body.svg` |
| Drawing data for the default mark and open and closed eyes | `cell/server/identity-assets/character.json` |
| Chat character body | `apps/chat/src/soft-body.png` |
| App, touch and notification icons | `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` and `badge-192.png` appear in both `apps/chat/public/assets/` and `cell/server/identity-assets/` |

## Replacing the artwork

Keep the existing filenames and image dimensions when supplying your own graphics. The browser build and the cell’s icon routes each use one of the icon directories in the table. Replace the drawing values in `cell/server/identity-assets/character.json` with your own SVG, paths and colours. The same file supplies the chat renderer and share cards. Rebuild the chat and cell after changing them.
