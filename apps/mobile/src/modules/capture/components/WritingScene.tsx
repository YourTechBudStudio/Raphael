import { View } from 'react-native';

import { areaInk, projectInk } from '../../../ui';
import { rose, SceneHeader, violet, type Tones } from '../../../ui/illustration';
import { Campsite, Windmill } from '../../collections';
import { NoteArt } from '../../resources';
import type { ComposerPlace } from './ComposerShell';
import { PaperPlane } from './PaperPlane';

/** What is being written, for the landscape it is written under. */
export type WritingSubject =
  | { readonly kind: 'note'; readonly id: number }
  | { readonly kind: 'area' | 'project'; readonly id: number }
  /** Not on the server yet. It takes the color of where it is going. */
  | { readonly kind: 'new'; readonly place: ComposerPlace | undefined };

/** The ink something is drawn in: its own, or for something new, its destination's. */
const inkOf = (subject: Exclude<WritingSubject, { kind: 'note' }>): Tones => {
  const owner = subject.kind === 'new' ? subject.place : subject;

  if (owner === undefined) return violet;
  if (owner.kind === 'inbox') return rose;

  return owner.kind === 'area' ? areaInk(owner.id) : projectInk(owner.id);
};

/**
 * The landscape over the writing: the one from the note's own card, or from the area's or project's
 * own page, so opening something to edit it does not feel like leaving it.
 */
export function WritingScene({ subject, height }: { subject: WritingSubject; height: number }) {
  if (subject.kind === 'note') {
    return (
      <View style={{ height, overflow: 'hidden' }} testID="writing-scene">
        <NoteArt height={height * 0.86} seed={subject.id} />
      </View>
    );
  }

  const tones = inkOf(subject);

  return (
    <SceneHeader ground={tones.mid} height={height}>
      {subject.kind === 'new' ? (
        <PaperPlane tones={tones} />
      ) : subject.kind === 'area' ? (
        <Windmill clear tones={tones} />
      ) : (
        <Campsite clear tones={tones} />
      )}
    </SceneHeader>
  );
}
