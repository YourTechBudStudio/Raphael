/**
 * Every plate is composed in the right-hand 200 units of this frame. The frame is wider than that so
 * a full-width card reveals more scenery instead of stretching or cropping the subject.
 */
export const FRAME = { width: 420, height: 200 } as const;

/** How much of the card's foot the art occupies. The card keeps its reading text above this. */
export const NOTE_ART_HEIGHT = 144;
