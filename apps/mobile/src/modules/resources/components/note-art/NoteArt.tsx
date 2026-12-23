import { useId, type ComponentType } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, Rect } from 'react-native-svg';

import { noteInk } from '../../../../ui';
import { Wash, type PlateProps } from '../../../../ui/illustration';
import { Blossom } from './Blossom';
import { Comet } from './Comet';
import { CrystalLake } from './CrystalLake';
import { Dusk } from './Dusk';
import { FloatingIslands } from './FloatingIslands';
import { FRAME, NOTE_ART_HEIGHT } from './frame';
import { GreatForest } from './GreatForest';
import { Mountains } from './Mountains';
import { Sigil } from './Sigil';
import { SummerSky } from './SummerSky';

/**
 * Landscapes only, ordered so neighbouring ids differ in scene and in color. The inks, in the same
 * order, are `noteInk`'s: a note's mark in a list has to match its card.
 */
const PLATES: readonly [ComponentType<PlateProps>, ...ComponentType<PlateProps>[]] = [
  SummerSky,
  Dusk,
  Mountains,
  Blossom,
  FloatingIslands,
  Comet,
  GreatForest,
  CrystalLake,
  Sigil,
];

/** How far down the art its sky takes to emerge from the card's paper. */
const FADE_HEIGHT = 84;

/**
 * The landscape at the foot of a note card, chosen by the note's id so it never changes. Its sky
 * dissolves upward into the card, so the whole card reads as one picture with the text in the air.
 *
 * Purely decorative, and kept out of the accessibility tree.
 */
export function NoteArt({ seed, height = NOTE_ART_HEIGHT }: { seed: number; height?: number }) {
  // React's ids contain characters that are not valid inside `url(#...)`.
  const id = useId().replaceAll(/[^a-zA-Z0-9]/g, '');
  const index = Math.abs(Math.trunc(seed));
  const Art = PLATES[index % PLATES.length] ?? PLATES[0];
  const tones = noteInk(index);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: tones.paper }]}
    >
      <Svg
        height={height}
        preserveAspectRatio="xMaxYMax slice"
        style={styles.foot}
        viewBox={`0 0 ${String(FRAME.width)} ${String(FRAME.height)}`}
        width="100%"
      >
        <Art id={id} tones={tones} />
      </Svg>
      {/* Its own layer, so the fade meets the art's visible edge however the frame is cropped. */}
      <Svg height={height} style={styles.foot} width="100%">
        <Defs>
          <Wash
            id={`${id}-fade`}
            stops={[
              [0, tones.paper],
              [0.3, tones.paper, 0.78],
              [0.65, tones.paper, 0.3],
              [1, tones.paper, 0],
            ]}
          />
        </Defs>
        <Rect fill={`url(#${id}-fade)`} height={FADE_HEIGHT} width="100%" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  foot: { position: 'absolute', bottom: 0, left: 0, right: 0 },
});
