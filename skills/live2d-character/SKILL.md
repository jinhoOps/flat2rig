---
name: live2d-character
description: Make the part sheets of an animated 2D character with your own image generator, so the flat2rig app can cut them into a rigged character. Use when the user asks to create a Live2D-style character, or part sheets, for flat2rig.
---

# Character part sheets for flat2rig

**You need only this skill folder** (`skills/live2d-character/`) from the repository. Do not install,
build or change flat2rig. Make the character folder outside the cloned repository (ask where, if that is
not clear). Commit and upload nothing; the only thing that leaves the computer is what you send to your
image service.

You make a handful of pictures of one character. The app cuts them into parts and animates them. The
app draws nothing: whatever should be seen has to be in your pictures, and whatever one part hides in
another picture has to be drawn complete.

You need an image generator that accepts reference pictures, the ability to save files, and Node 22 or
newer for the two scripts in `scripts/`. If you cannot generate images or save them as PNG files, say so
and stop.

Speak to the user in Korean. Work in one new folder, named after the character.

## Step 1: ask

> 캐릭터의 참고 그림을 한 장 이상 보내 주시고, 이름을 알려 주세요. 참고 그림은 제가 쓰는 이미지
> 서비스로 전송됩니다. 괜찮으신가요?

Do not continue without a yes and at least one picture (or, if the user has none, a written description
they confirm).

## Step 2: the front picture

Make `front.png` first. Everything else is drawn from it.

- One character, full body (or head and chest if the user wants a bust), facing the viewer.
- Head upright, not tilted or turned; face left and right symmetric; eyes open and looking ahead.
- Arms slightly away from the body; hands do not touch the face, hair or body.
- Mouth closed and neutral. No wink, no big smile.
- All hair visible down to its tips; nothing cut off at the top or sides.
- One flat background colour, nothing else: no floor, shadow, text, frame or decoration.
- Portrait 2:3, the largest size your generator offers (at least 1024 × 1536).

**Background colour** (the common colour, for every sheet but the hair): green `#00FF00`; magenta
`#FF00FF` if the character wears or has green; blue `#0000FF` if it has both.

**The two hair sheets use white `#FFFFFF`** instead: hair tips come out cleaner against white. If the
hair is white or very pale, use the common colour for them too.

Show it and ask:

> 이 모습으로 만들까요? 고칠 점이 있으면 말씀해 주세요. 이 그림을 기준으로 나머지를 모두 만듭니다.

Go on only after the user approves.

## Step 3: the sheets

Attach `front.png` to **every** request, and ask for the same art style, line weight and colours. Make
one sheet per request. Replace `{BG}` with the background colour's hex code.

In the two hair prompts `{BG}` is the hair background (normally `#FFFFFF`).

Rules for all sheets: flat `{BG}` background; no text, letters, numbers, labels, arrows, frames, grid
lines, shadows, glows or watermarks; parts never touch each other or the edge; nothing tilted; leave the
bottom right corner empty.

### `body.png`, `hair_front.png`, `hair_back.png`: same framing as the front

Same picture size, same position, same scale. Think of them as the front picture with everything else
erased, and the hidden places painted in.

**body.png**

> Redraw the attached character exactly in place, same size, position and pose, with all hair and all
> headwear and glasses removed: a smooth bald head. Remove the eyes, eyebrows and mouth and paint plain skin there;
> keep the nose, blush, ears and the jaw outline. Draw the neck, shoulders and clothes complete,
> including every area the hair covered. Keep the clothes on. Flat {BG} background. No text.

The body is always clothed. If a garment has to be removed to show what is under it, use a plain opaque
one-colour bodysuit. Never draw nudity.

**hair_front.png**

> Keep only the bangs and the side locks that lie in front of the face, neck and clothes, exactly where
> they are in the attached picture. Complete them down to their tips. Erase the face, body, clothes,
> headwear, glasses and all hair behind the head. Flat {BG} background. No text.

**hair_back.png**

> Draw only the hair behind the head and body of the attached character, as one complete mass in the same
> place and at the same size: fill the whole area where the head, neck and body would cover it, with no
> hole or cut-out. No face, body, clothes, headwear or front bangs. Flat {BG} background. No text.

### `face.png`: the face parts, on a fixed grid

First draw the guide pictures and attach `layout-face.png` as a second reference:

```sh
node <this skill>/scripts/layout.mjs <character folder> green    # or magenta, blue
```

The sheet is portrait 2:3 with 2 columns and 5 rows of equal cells, one item per darker patch of the
guide, in this order:

| | left column | right column |
|---|---|---|
| row 1 | `eyes_open`: the two eyes without any lashes: white and complete round iris with highlights | `lashes_upper`: the two upper lash lines |
| row 2 | `lashes_lower`: the two lower lashes | `brows`: the two eyebrows |
| row 3 | `eyes_smile`: the two smiling eyes | `eyes_closed`: the two closed eyes |
| row 4 | `mouth_rest`: the mouth as in the front picture | `mouth_smile`: a closed smile |
| row 5 | `mouth_round`: a small round "o" | `mouth_talk`: a talking mouth |

"Two" means the pair as seen on the character: the left one on the left, the right one on the right,
as far apart as the eyes are on the face. Draw every item at **one common scale**: the eyes are the same
size in every eye cell, and the mouths are as small next to them as on the face.

> A sheet of separate face parts of the attached character, placed exactly on the patches of the second
> picture, which is only a placement guide: no patch may remain visible. Flat {BG} background, no skin
> behind any part, no circles or boxes around parts, no text. Cells, row by row: (1) both eyes without
> eyelashes, whites and full round irises; both upper eyelash lines. (2) both lower eyelashes; both
> eyebrows. (3) both eyes smiling: the closed eye line bent gently upward, low and soft; both eyes
> closed. (4) the mouth at rest; a small closed smile. (5) a small round open mouth; a talking mouth,
> slightly open, thin upper teeth only. Keep expressions subtle.

If, after three tries, the generator still cannot draw the eyes without lashes, keep whole open eyes in
`eyes_open` and say so in the handover: the app removes the lashes with the help of `lashes_upper` and
`lashes_lower`. A faint skin tone left behind a face part is accepted the same way.

### `extra.png`: only when the character has such things

Portrait 2:3, 2 columns × 3 rows: `glasses`, `headwear_front`, `headwear_back` (the part behind the
head), `ears` (animal ears, a pair), `arm_left`, `arm_right` (only if an arm covers part of the body;
then draw `body.png` without that arm). Leave unused cells empty. Ribbons and hair ornaments belong to
the headwear if they move with the head.

## Step 4: restraint

Exaggerated expressions look wrong once they move. Measure against the distance between the two eye
centres, called D.

- Smiling eye: the closed eye bent upward. The arch is at most about a quarter of the eye's width, and
  the line stays between the closed-lid height and the middle of the eye. Not a high round `∩`.
- Talking mouth: about D/3 wide, never over D/2, at most about D/4 tall. Thin upper teeth only; no
  separate teeth, no lower teeth.
- Closed smile: modest, at most about D/2 wide, corners only slightly up.
- Same line weight, line colour and lash style in every expression as in the open eyes.
- Do not draw turned heads or motion tests. The app makes the head turn itself.

## Step 5: write `sheets.json` and check

```json
{
  "schema": 1,
  "name": "캐릭터 이름",
  "background": "#00FF00",
  "sheets": {
    "front": { "file": "front.png" },
    "body": { "file": "body.png" },
    "hair_front": { "file": "hair_front.png", "background": "#FFFFFF" },
    "hair_back": { "file": "hair_back.png", "background": "#FFFFFF" },
    "face": {
      "file": "face.png",
      "grid": { "cols": 2, "rows": 5, "cells": ["eyes_open", "lashes_upper", "lashes_lower", "brows", "eyes_smile", "eyes_closed", "mouth_rest", "mouth_smile", "mouth_round", "mouth_talk"] }
    },
    "extra": {
      "file": "extra.png",
      "grid": { "cols": 2, "rows": 3, "cells": ["glasses", "headwear_front", "headwear_back", "ears", "arm_left", "arm_right"] }
    }
  }
}
```

`background` at the top is the common colour; a sheet drawn on another colour names its own. Leave the
`extra` entry out if there is no `extra.png`. Then run:

```sh
node <this skill>/scripts/check.mjs <character folder>
```

It prints, per sheet, what is wrong. The script cannot read letters or judge a drawing, so also look at
every sheet yourself:

- Is there any text, frame, patch or skin behind a part?
- Does `body.png` have a bald head with no eyes, brows or mouth, and complete clothes?
- Is `hair_back.png` one whole mass without a face-shaped hole?
- Is it the same character, with the same colours, in every picture?

Draw again **only** the sheets that fail, saying what was wrong. After three tries for one sheet, stop,
and tell the user honestly which problem remains.

## Step 6: show, then hand over

Expressions are a matter of taste. Show the user the sheets and ask:

> 눈웃음과 입 모양이 과하지 않은지 봐 주세요. 고칠 시트가 있으면 말씀해 주세요.

Redraw what they ask for and check again. After a yes: the folder holds the pictures and `sheets.json`. Delete the `layout-*.png` guides. Then tell the user:

> 파츠 시트를 만들었습니다: `<폴더 경로>`
> flat2rig를 열고 시작 화면의 "파츠 시트 열기"에서 이 폴더를 선택하세요.

Add any remaining problem in one or two plain Korean sentences. Do not call it finished if the check
still fails.
