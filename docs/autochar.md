# One front picture to a finished character

`src/autochar/` builds an engine character from one front picture with no per-character settings.
It has no screens yet; `scripts/autochar.mjs` drives it.

```
node scripts/autochar.mjs <picture> <out dir> --models <dir> [--comfy url] [--id pack] [--name n]
                          [--engine <engine copy>] [--stop split]
```

It needs `cargo build --release --bin autochar-cli`, a running ComfyUI and the face models. Every
model call is cached in `<out dir>/cache`, so a rerun repeats only what changed.

## Steps

1. `prepare.ts` cuts the figure out, enlarges it and finds the face landmarks.
2. Ming splits the head crop into visible layers (eyes, mouth, brows, glasses, hair).
3. `draw.ts` has Qwen-Image-Edit draw what the picture hides, one thing per drawing: bald body,
   torso without arms, arms, hair from behind, bare face, closed eyes, open mouth. `register.ts`
   places each one on the original and `select.ts` chooses among seeds by score, colour, leftovers
   and cut edges.
4. `assemble.ts` makes the engine parts. `restore.ts` writes the original's pixels back into
   whatever is visible, so the rest pose equals the original; drawings only fill what is hidden.
5. `selfcheck.ts` lists problems in Korean.

The front hair is never redrawn: asked for it alone, the model paints a different wig. All lengths
are multiples of the eye distance.

## Models and licences

The app ships and downloads no model. The user installs them in ComfyUI; `qwen.rs` and `ming.rs`
check that the nodes and files exist and say what is missing.

| Model | Licence |
| --- | --- |
| Qwen/Qwen-Image-Edit-2511 | Apache-2.0 |
| lightx2v/Qwen-Image-Edit-2511-Lightning (8-step LoRA) | Apache-2.0 |
| Qwen/Qwen2.5-VL-7B-Instruct (text encoder) | Apache-2.0 |
| Comfy-Org/Qwen-Image-Edit_ComfyUI, Comfy-Org/Qwen-Image_ComfyUI (packaged weights) | Apache-2.0 |
| Winnougan/Qwen-Image-INT8 | Apache-2.0 |
| Ming-Image-0.2-Design-Layer | MIT |

Licences were read from each model's Hugging Face entry on 2026-12-14.
