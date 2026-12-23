import { normalizeTag } from '@raphael/contracts/nodes';
import clsx from 'clsx';
import { Pencil, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';

import {
  colors,
  IconButton,
  SavePill,
  Sheet,
  SheetBody,
  SheetHeader,
  TagField,
  useSettledFocus,
} from '../../../ui';

export interface DetailsSheetProps {
  visible: boolean;
  /**
   * Changes per opening, and it is what the drafts are seeded from.
   *
   * Seeding from `slug` and `tags` directly would re-seed whenever those props changed identity -
   * an autosave landing while someone typed would replace a half-typed ID with the stored one.
   * Nothing but a new opening may forget what was typed.
   */
  sessionId: number;
  /** What the ID field is called on this entity: "note ID", "area ID", "project ID". Never "slug". */
  idLabel: string;
  /**
   * The stored ID, or null where there is not one yet.
   *
   * A new note has no ID until the server derives one from the title, so the sheet then shows tags
   * only. The edit screen always passes one.
   */
  slug: string | null;
  tags: readonly string[];
  /** Tags in use on other notes, offered for reuse. */
  suggestions?: readonly string[] | undefined;
  /**
   * The entity is archived: the same layout, and nothing in it can change. The tags and ID stay
   * readable, because reading an archived note's details is legitimate; only changing them is refused.
   * `subtitle` says why and the way back, which only the screen's lifecycle can word.
   */
  readOnly?: { readonly subtitle: string } | null | undefined;
  /** Committed once, on Done. Nothing here is written per keystroke. */
  onDone: (details: { slug: string | null; tags: readonly string[] }) => void;
  onClose: () => void;
}

/** Sentence case for a label a person reads, from the lower-case name the status line uses. */
const sentenceCase = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

/**
 * The ID and the tags, edited together and committed once.
 *
 * **One commit, on Done.** Everything typed here lives in this component until then, because the ID
 * is autosaved the moment it reaches the row and a half-typed one is a real request to a real
 * server - refused, and refused again on the next keystroke. Closing any other way forgets what was
 * typed, which is what makes Cancel mean something.
 *
 * **Tags come first**, because they are what the chip that opens this is called and what people open
 * it for. The ID is one quiet row below them, and a new note has none yet.
 *
 * **Tags are normalized on the way in, and the ID is not.** A tag's identity is the contract's to
 * decide and `normalizeTag` is that decision, so passing every entry through it is what keeps the
 * editor's tags and the server's in one identity - without it, an editor holding `work` and `work `
 * diffs to an addition the server refuses as a repeat, forever. The ID is free text on purpose: the
 * server is the only thing that knows whether one is taken, and a client that pre-normalized it would
 * be guessing at a rule it does not own.
 */
export function DetailsSheet({
  visible,
  sessionId,
  idLabel,
  slug,
  tags,
  suggestions,
  readOnly: readOnlyMode = null,
  onDone,
  onClose,
}: DetailsSheetProps) {
  const readOnly = readOnlyMode !== null;
  const [draftSlug, setDraftSlug] = useState(slug ?? '');
  const [draftTags, setDraftTags] = useState<readonly string[]>(tags);
  const [entry, setEntry] = useState('');
  const tagInput = useRef<TextInput>(null);
  /** What this opening began with. Compared against, never re-read from the props as they move. */
  const opened = useRef({ slug, tags });

  // A fresh copy each time it opens - keyed on the opening alone, so a record moving underneath the
  // sheet cannot forget what someone is in the middle of typing.
  useEffect(() => {
    opened.current = { slug, tags };
    setDraftSlug(slug ?? '');
    setDraftTags(tags);
    setEntry('');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the opening is the trigger; see `sessionId`
  }, [sessionId]);

  // With what is still in the field: a tag typed and not yet added is one the person meant, so Done
  // takes it too. An empty entry and an exact repeat are both no-ops rather than errors; everything
  // else about a tag - its length, how many there are - is the server's to judge.
  const pending = normalizeTag(entry);
  const withPending =
    pending === '' || draftTags.includes(pending) ? draftTags : [...draftTags, pending];

  const addTag = (tag: string) => {
    setEntry('');
    if (!draftTags.includes(tag)) setDraftTags([...draftTags, tag]);
  };

  // With no tags there is only one thing to do here, so the field is ready for it. With some, the
  // person may be here to read or remove one, and the keyboard would cover the note for nothing.
  useSettledFocus(tagInput, visible && !readOnly && tags.length === 0);

  // Against what the sheet opened with, for the same reason the seeding is: a record that moved
  // underneath it must not decide whether Done is offered for what is on screen.
  const since = opened.current;
  const changed =
    !readOnly &&
    ((since.slug !== null && draftSlug !== since.slug) ||
      withPending.length !== since.tags.length ||
      withPending.some((tag, index) => tag !== since.tags[index]));

  return (
    <Sheet
      className="gap-5 px-5 pb-4"
      label="the details sheet"
      onClose={onClose}
      visible={visible}
      testID="details-sheet"
    >
      <SheetHeader
        leading={<IconButton icon={X} label={readOnly ? 'Close' : 'Cancel'} onPress={onClose} />}
        subtitle={readOnlyMode?.subtitle}
        title="Tags"
        trailing={
          readOnly ? undefined : (
            <SavePill
              accessibilityHint={
                since.slug === null ? 'Applies the tags' : `Applies the ${idLabel} and tags`
              }
              disabled={!changed}
              label="Done"
              onPress={() => {
                onDone({ slug: since.slug === null ? null : draftSlug.trim(), tags: withPending });
              }}
              testID="details-done"
            />
          )
        }
      />

      {/* Full width, so the row of suggestions scrolls to the sheet's own edges. */}
      <SheetBody className="-mx-5" contentContainerStyle={{ gap: 12, paddingHorizontal: 20 }}>
        <TagField
          entry={entry}
          hint="Tags help you find this later."
          inputLabel="New tag"
          inputRef={tagInput}
          inputTestID="details-tag-entry"
          onAdd={addTag}
          onEntry={setEntry}
          onRemove={(tag) => {
            setDraftTags(draftTags.filter((item) => item !== tag));
          }}
          pending={pending}
          readOnly={readOnly}
          removeHint="Removes this tag"
          suggestions={suggestions}
          tags={draftTags}
        />

        {since.slug === null ? null : (
          <View className="min-h-12 flex-row items-center gap-3 border-t border-line pt-2">
            <Text className="font-body-medium text-[15px] text-ink-soft">
              {sentenceCase(idLabel)}
            </Text>
            <TextInput
              accessibilityHint="Used in links to this. It has to be unique where it lives"
              accessibilityLabel={sentenceCase(idLabel)}
              accessibilityState={{ disabled: readOnly }}
              autoCapitalize="none"
              autoCorrect={false}
              className={clsx(
                'h-12 min-w-0 flex-1 text-right font-body text-[16px]',
                readOnly ? 'text-ink-soft' : 'text-ink',
              )}
              editable={!readOnly}
              onChangeText={setDraftSlug}
              placeholder={idLabel}
              placeholderTextColor={colors.inkSoft}
              returnKeyType="done"
              testID="details-slug"
              value={draftSlug}
            />
            {readOnly ? null : <Pencil color={colors.inkSoft} size={16} strokeWidth={2} />}
          </View>
        )}
      </SheetBody>
    </Sheet>
  );
}
