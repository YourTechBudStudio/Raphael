import { useState, type ReactNode } from 'react';
import { Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SceneHeader } from '../illustration';
import { gutter, radii } from '../theme';
import { Screen, type ScreenProps } from './Screen';
import { isShortWord, TITLE_MAX_LINES, titleType } from './title-type';

/** The top bar and the space around it, above the scrolling content and below the safe area. */
const TOP_BAR_SPACE = 80;
/** Room for the scene's subject beside a one-line title. */
const TITLE_BLOCK_HEIGHT = 108;
/** What a title may take of the row, so it never runs under the scene's subject. */
const TITLE_SHARE = 0.66;
/** A single word cannot wrap, so it may reach further over the sky before it is made smaller. */
const WORD_SHARE = 0.72;
/** The narrower column gets more lines, so an ordinary long name is still read whole. */
const TITLE_LINES_BESIDE_SCENE = 4;

export interface PageScene {
  /** A `Backdrop` with `fit="slot"`. */
  readonly art: ReactNode;
  /** The scene's nearest color, carried on below it while a pull stretches the page. */
  readonly ground: string;
}

export interface ScenePageProps extends Omit<
  ScreenProps,
  'backdrop' | 'className' | 'contentContainerStyle' | 'header'
> {
  /** The top bar. It is given the title once that has scrolled away, to say it instead. */
  header: (scrolledTitle: string | undefined) => ReactNode;
  title: string;
  /** States that belong to the title, such as Archive, in a row under it. */
  states?: ReactNode | undefined;
  /**
   * The landscape behind the title. Without one the page is plain, which is how it looks before it is
   * known what is here, and when a `foot` scene takes the whole screen instead.
   */
  scene?: PageScene | undefined;
}

/**
 * The page every main screen shares: a landscape at the top with the title in its sky, and the
 * content on a sheet that slides up over it. The title and the sheet scroll together; the top bar
 * and the landscape stay.
 */
export function ScenePage({
  header,
  title,
  states,
  scene,
  foot,
  children,
  ...screen
}: ScenePageProps) {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const [titleHeight, setTitleHeight] = useState(TITLE_BLOCK_HEIGHT);
  const [titleGone, setTitleGone] = useState(false);
  const onSheet = scene !== undefined;
  const row = width - gutter * 2;
  const oneWord = isShortWord(title, row * (onSheet ? WORD_SHARE : 1), fontScale);
  const titleWidth = row * (onSheet ? (oneWord ? WORD_SHARE : TITLE_SHARE) : 1);

  return (
    <Screen
      {...screen}
      backdrop={
        scene === undefined ? undefined : (
          <SceneHeader
            ground={scene.ground}
            height={insets.top + TOP_BAR_SPACE + titleHeight + radii.sheet}
          >
            {scene.art}
          </SceneHeader>
        )
      }
      contentContainerStyle={onSheet ? { flexGrow: 1 } : undefined}
      foot={foot}
      header={header(titleGone ? title : undefined)}
      onPassMark={setTitleGone}
      scrollMark={titleHeight * 0.6}
    >
      <View
        className="pb-4"
        onLayout={({ nativeEvent }) => {
          setTitleHeight(nativeEvent.layout.height);
        }}
        style={onSheet ? { minHeight: TITLE_BLOCK_HEIGHT } : undefined}
      >
        <Text
          accessibilityLabel={title}
          accessibilityRole="header"
          className="font-heading text-ink"
          // A word broken across lines is worse than a smaller one, whatever the estimate said.
          adjustsFontSizeToFit={oneWord}
          numberOfLines={oneWord ? 1 : onSheet ? TITLE_LINES_BESIDE_SCENE : TITLE_MAX_LINES}
          style={[titleType(title, titleWidth, fontScale, onSheet), { maxWidth: titleWidth }]}
        >
          {title}
        </Text>
        {/* Toggles center their mark in a wide target, so the row steps back to the title's edge. */}
        {states === undefined ? null : (
          <View className="-ml-2.5 mt-1 flex-row flex-wrap items-center gap-x-3">{states}</View>
        )}
      </View>

      <View
        className={onSheet ? 'flex-1 gap-7 bg-canvas pt-6' : 'gap-7'}
        style={
          onSheet
            ? {
                marginHorizontal: -gutter,
                paddingHorizontal: gutter,
                borderTopLeftRadius: radii.sheet,
                borderTopRightRadius: radii.sheet,
                minHeight: 240,
              }
            : undefined
        }
      >
        {children}
      </View>
    </Screen>
  );
}
