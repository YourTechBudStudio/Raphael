import { ChevronRight, CloudOff } from 'lucide-react-native';
import { View } from 'react-native';

import { Chip, Screen, SectionHeading, useBackPress } from '../../../ui';
import { ProjectShelf } from '../../collections';
import { HomeTopBar } from '../../navigation';
import { NoteCard } from '../../resources';
import { InboxChip } from '../components/InboxChip';
import { NOTES, PROJECTS } from './fixtures';

const nothing = () => undefined;

export interface HomeMockProps {
  inbox: number;
  unfinished: number;
  onInbox: () => void;
  onBrowse: () => void;
  onLeave: () => void;
}

/** Home's top, with its real parts and invented contents. Only the chips and Browse do anything. */
export function HomeMock({ inbox, unfinished, onInbox, onBrowse, onLeave }: HomeMockProps) {
  useBackPress(true, onLeave);

  return (
    <Screen header={<HomeTopBar onBrowse={onBrowse} onSearch={nothing} onSettings={nothing} />}>
      <View className="gap-7">
        {inbox + unfinished === 0 ? null : (
          <View className="flex-row flex-wrap gap-2">
            {unfinished === 0 ? null : (
              <Chip
                icon={CloudOff}
                label={`${String(unfinished)} unfinished`}
                onPress={nothing}
                trailingIcon={ChevronRight}
                variant="warm"
              />
            )}
            {inbox === 0 ? null : <InboxChip count={inbox} onPress={onInbox} />}
          </View>
        )}
        <View className="gap-7" pointerEvents="none">
          <View className="gap-3">
            <SectionHeading>Active projects</SectionHeading>
            <ProjectShelf projects={PROJECTS} />
          </View>
          <View className="gap-3">
            <SectionHeading>Notes and files</SectionHeading>
            <View className="flex-row gap-3">
              {NOTES.map((note) => (
                <View className="flex-1" key={note.id}>
                  <NoteCard note={note} />
                </View>
              ))}
            </View>
          </View>
        </View>
      </View>
    </Screen>
  );
}
