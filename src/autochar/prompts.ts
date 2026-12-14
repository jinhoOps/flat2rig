/**
 * Instructions for the image model and the layer split. They name parts, never a character's colours or
 * clothes; adapted from our own `tools/characters/prompts`. One drawing asks for one thing. There is
 * no front-hair drawing: the original shows all of the front hair.
 */
import type { GroundName } from "./cutout";

export type DrawingName = "body" | "torso" | "arms" | "rear" | "bare" | "closed" | "open";

const KEEP = "Do not move or resize anything, and keep the same colors and clean anime line art.";
const ground = (g: GroundName) => `a plain flat ${g} background`;

export function drawingPrompt(name: DrawingName, g: GroundName): string {
  switch (name) {
    case "body":
      return `Remove all of the hair and remove any hood, hat, ribbons and hair accessories from the head, leaving a completely bald bare round head. With the hair gone, draw the whole clothing clearly: the complete bare neck, the neckline exactly as the clothing already has it (never add a collar, choker or garment that is not there), both shoulders with clean outlines, and both sleeves from shoulder to hand. Where hair covered the clothes, continue the cloth plainly in the same colors and folds. ${KEEP} Keep exactly the same pose and hands. Use ${ground(g)}.`;
    case "torso":
      return `Remove both arms completely, including their sleeves and hands. Draw the torso that was behind them: continue the clothing to a complete clean side outline from the armpit to the hem on both sides. Keep the head, neck, collar and everything else exactly as it is. ${KEEP} Use ${ground(g)}.`;
    case "arms":
      return `Keep only the two arms with their sleeves and hands, each drawn complete from the top of the shoulder to the fingertips. Erase the head, the neck, the torso, the legs and everything else, so that nothing but the two separate arms remains on ${ground(g)}. ${KEEP}`;
    case "rear":
      return `Draw only this character's hair as seen from behind: one single continuous mass of back hair from a smooth round top of the head down to the tips, with the same color, length, width, curls and clean anime line art. No head, no face, no ears, no neck, no body and no clothes: nothing but the hair on ${ground(g)}.`;
    case "bare":
      return `Picture 1 is a character illustration. Remove all of the hair, any hood, hat, ribbons, hair clips and eyeglasses, and remove the eyes, the eyebrows and the mouth. Leave only a clean bald head with smooth blank face skin: complete skull shape, complete face outline, both ears, forehead and neck in the same skin tone and thin line art. Keep everything else exactly as it is, including size and position. Do not add anything.`;
    case "closed":
      return `Picture 1 is a character illustration. Change only the eyes: close both eyes in a happy smile, each eye one upward curving arc like ^ ^, drawn in the same lash color, the same thickness and the same lash tips as the open upper lashes. Do not change the eyebrows, the mouth, the face, the hair, the size or the position. Do not add anything else.`;
    case "open":
      return `Picture 1 is a character illustration. Change only the mouth: a happy laughing open mouth, wide and flat along the top and rounded below, showing a row of white upper teeth and a pink tongue inside, about one third wider than the closed mouth, in the same lip color and line style. Do not change the eyes, the eyebrows, the nose, the face outline, the hair, the size or the position.`;
  }
}

/** Head crop split: the visible pieces of the face, headwear and glasses among them. */
export const MING_CHARACTER_PROMPT = `Decompose this image into 13 layers with the following specifications:

Number of layers: 13
Layer 1: Headwear. Hat, hood, ribbons and hair clips worn on the head.
Layer 2: Eyewear. Eyeglasses frames and lenses.
Layer 3: Front Hair. Front bangs and side locks of the character.
Layer 4: Eyelashes. Upper eyelid lines and eyelashes of both eyes.
Layer 5: Irides. Irises and pupils of both eyes with highlights.
Layer 6: Eyewhite. White sclera of both eyes.
Layer 7: Eyebrows. Both eyebrows.
Layer 8: Mouth. The mouth.
Layer 9: Head (Source Base). Face skin with ears and outline, without eyes, eyebrows, mouth and hair.
Layer 10: Neck. Neck skin.
Layer 11: Topwear. The upper body clothing.
Layer 12: Back Hair. Hair behind the head and shoulders.
Layer 13: Background. The background.`;
