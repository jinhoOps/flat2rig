# flat2rig logo and mascot

`public/logo.svg` is the source drawing: plain black line art of a chibi girl with long wavy hair, a blazer and a pleated skirt, with thin cobalt rig guides on the face. After changing it, run `node scripts/brand-assets.mjs`, which writes `public/brand/mark.svg`, `mark-reverse.svg` and `src/brand/characterArt.ts`.

## App icon

`public/brand/logo-icon.svg` is the face of the original twin-tail character, cropped from the previous logo because its few bold lines stay readable at small sizes. `BrandMark`, the favicons and every file in `src-tauri/icons` use it. To rebuild the app icons, render it to a 1024 px transparent PNG and run `npx tauri icon <png>`.

## Animated mascot

`src/brand/characterRig.ts` bends the logo's own line art with one continuous warp: head turn, trailing hair, skirt, fists, raised leg and breathing. The eyes and mouth are drawn separately so they can blink and change expression; their positions are set by hand in `EYES` and must be adjusted if the face in the logo moves.

`Character.tsx` shows it on the landing page, welcome screen, pet window and `/brand.html`. It follows the pointer, blinks, and hops with raised fists when clicked. With reduced motion it draws a still pose, and it stops drawing offscreen. It is a hand-built canvas animation and does not run the studio rig engine, so do not caption it as engine output.
