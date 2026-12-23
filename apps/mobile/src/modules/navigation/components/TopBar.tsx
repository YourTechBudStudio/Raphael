import { ChevronLeft, ListTree, Search, Settings } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { Chip, IconButton, type ChipProps } from '../../../ui';

/** How many trailing path segments the location chip shows before it elides the head. */
const VISIBLE_PATH_SEGMENTS = 2;

/**
 * The chip shows the tail of the path, the way the boards do: `Creative work / Design`.
 * Anything above it is replaced by a leading ellipsis, so the current location stays readable.
 *
 * An empty path means the location is genuinely not known - neither the hierarchy nor the server
 * could name it. The chip then says only what pressing it does. It used to say "Areas", which reads
 * as a location and is one the screens had no grounds to claim: a project can never sit at the top
 * level, so that was a statement about the hierarchy that could not have been true.
 */
function formatPath(path: readonly string[]): string {
  if (path.length === 0) return 'Browse';

  const visible = path.slice(-VISIBLE_PATH_SEGMENTS);
  const elided = path.length > visible.length;
  return `${elided ? '… / ' : ''}${visible.join(' / ')}`;
}

interface BrowseChipProps extends Pick<
  ChipProps,
  'label' | 'mark' | 'accessibilityHint' | 'accessibilityLabel'
> {
  onPress: () => void;
}

/** One pill in one place: into Browse with the tree, or up to the parent with its picture and name. */
function BrowseChip({ mark, accessibilityHint, ...chip }: BrowseChipProps) {
  return (
    <Chip
      {...chip}
      accessibilityHint={accessibilityHint ?? 'Opens the list of areas and projects'}
      mark={mark}
      icon={mark === undefined ? ListTree : undefined}
      style={{ flexShrink: 1 }}
    />
  );
}

export interface HomeTopBarProps {
  onBrowse: () => void;
  onSearch: () => void;
  onSettings: () => void;
  testID?: string | undefined;
}

/** Home: the wordmark, the Browse chip, search, and settings. */
export function HomeTopBar({ onBrowse, onSearch, onSettings, testID }: HomeTopBarProps) {
  return (
    <View className="h-14 flex-row items-center justify-between" testID={testID}>
      <Text
        accessibilityRole="header"
        adjustsFontSizeToFit
        className="font-heading text-[30px] leading-[38px] text-ink"
        // The wordmark scales with the platform text size, but only so far: past this the row
        // would push the Browse chip and the two icon actions off the screen.
        maxFontSizeMultiplier={1.2}
        numberOfLines={1}
      >
        raphael
      </Text>
      {/* The last icon’s own padding reaches into the gutter, so its drawing lines up with the page. */}
      <View className="-mr-2.5 flex-row items-center gap-1">
        <BrowseChip label="Browse" onPress={onBrowse} />
        <IconButton icon={Search} label="Search" onPress={onSearch} />
        <IconButton
          accessibilityHint="Opens settings, including the server connection"
          icon={Settings}
          label="Settings"
          onPress={onSettings}
        />
      </View>
    </View>
  );
}

/** The page's own title, once it has scrolled out of sight. The page's heading is still the header. */
function BarTitle({ children }: { children: string }) {
  return (
    <Text
      accessibilityElementsHidden
      className="flex-1 px-1 font-heading text-[18px] leading-[24px] text-ink"
      importantForAccessibility="no-hide-descendants"
      maxFontSizeMultiplier={1.3}
      numberOfLines={1}
    >
      {children}
    </Text>
  );
}

export interface BackTopBarProps {
  /** Said in the bar, while the page's own title is out of sight. */
  title?: string | undefined;
  onBack: () => void;
  /** Left out where there is nothing to look for from here. */
  onSearch?: (() => void) | undefined;
  testID?: string | undefined;
}

/** Browse, Unfinished and Settings: back, over a page that carries its own title. */
export function BackTopBar({ title, onBack, onSearch, testID }: BackTopBarProps) {
  return (
    <View className="-mx-2.5 h-14 flex-row items-center justify-between" testID={testID}>
      <IconButton icon={ChevronLeft} label="Back" onPress={onBack} />
      {title === undefined ? null : <BarTitle>{title}</BarTitle>}
      {onSearch === undefined ? null : (
        <IconButton icon={Search} label="Search" onPress={onSearch} />
      )}
    </View>
  );
}

export interface LocationTopBarProps {
  /** Said in place of the pill, while the page's own title is out of sight. */
  title?: string | undefined;
  /** Where this screen sits, ending at its parent: `['Creative work']` for the area "Design". */
  path: readonly string[];
  /** The parent itself, when known, so the chip carries its mark. */
  parent?: { readonly kind: ContainerRef['type']; readonly id: number } | undefined;
  onBack: () => void;
  /** The pill names the parent, so it goes there. */
  onOpenParent?: ((parent: ContainerRef) => void) | undefined;
  /** And where there is none to name, it says Browse and opens that. */
  onOpenBrowse: () => void;
  onSearch: () => void;
  /** The container's own controls, after search. */
  trailing?: ReactNode | undefined;
  testID?: string | undefined;
}

/** Area and Project: back, the pill for what it sits in, search, and the screen's own controls. */
export function LocationTopBar({
  title,
  path,
  parent,
  onBack,
  onOpenParent,
  onOpenBrowse,
  onSearch,
  trailing,
  testID,
}: LocationTopBarProps) {
  // With its mark, the parent's own name is enough; the spoken label keeps the whole way there.
  const label = parent === undefined ? formatPath(path) : (path.at(-1) ?? formatPath(path));
  const up: ContainerRef | undefined =
    parent === undefined ? undefined : { type: parent.kind, id: parent.id };

  return (
    <View className="-mx-2.5 h-14 flex-row items-center" testID={testID}>
      <IconButton icon={ChevronLeft} label="Back" onPress={onBack} />
      {/* As wide as its name, so it is the same control here as on Home. */}
      {title !== undefined ? (
        <BarTitle>{title}</BarTitle>
      ) : (
        <View className="flex-1 flex-row">
          <BrowseChip
            accessibilityLabel={path.length === 0 ? 'Browse' : `Location: ${path.join(', ')}`}
            accessibilityHint={up === undefined ? undefined : `Opens this ${up.type}`}
            mark={parent}
            label={label}
            onPress={
              up === undefined || onOpenParent === undefined
                ? onOpenBrowse
                : () => {
                    onOpenParent(up);
                  }
            }
          />
        </View>
      )}
      <IconButton icon={Search} label="Search" onPress={onSearch} />
      {trailing}
    </View>
  );
}
