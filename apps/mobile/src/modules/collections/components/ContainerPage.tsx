import { Ellipsis } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';

import type { ContainerRef, ContainerType } from '../../../infrastructure/api/contracts';
import {
  areaInk,
  PrimaryButton,
  FavoriteButton,
  IconButton,
  projectInk,
  Screen,
  ScenePage,
  SectionError,
  Snackbar,
  type ScenePageProps,
} from '../../../ui';
import { violet } from '../../../ui/illustration';
import { RejectionNotice } from '../../connection';
import { useFavoriteToggle, type FavoriteRead } from '../../favorites';
import {
  UNAVAILABLE_WHILE_ARCHIVED_HINT,
  useLifecycleAction,
  type LifecycleView,
} from '../../lifecycle';
import {
  goBack,
  LocationTopBar,
  openBrowse,
  openEditor,
  openHome,
  openSearch,
  type LocationTopBarProps,
  useOpenParent,
} from '../../navigation';
import { SelectionBar } from '../../resources';
import { containerLookup, useHierarchy } from '../client/queries';
import type { ResourcePage } from '../client/resource-page';
import { Campsite } from './Campsite';
import { ArchiveLines, ArchiveToggle } from './ContainerArchive';
import { ContainerMenuSheet } from './ContainerMenuSheet';
import { Windmill } from './Windmill';

/** Where a page sits, for its top bar. */
export type Location = Pick<LocationTopBarProps, 'path' | 'parent'>;

export interface ContainerPageProps extends Pick<
  ScenePageProps,
  'children' | 'onEndReached' | 'onRefresh' | 'refreshing'
> {
  target: ContainerRef;
  /** The server's Get, or undefined until it answers. */
  entity:
    | {
        readonly id: number;
        readonly title: string;
        readonly description: string;
        readonly revision: number;
        readonly isFavorite: boolean;
        readonly body: { readonly format: string; readonly value?: unknown };
      }
    | undefined;
  view: LifecycleView | null;
  location: Location;
  /** Its notes and files, whose selection takes the top bar's place. */
  resources: Pick<ResourcePage, 'selection' | 'notice'>;
  /** A state of its own beside the star, such as whether a project is active. */
  control?: ReactNode | undefined;
  /**
   * `empty` only when it is known that nothing is here, and then the scene fills the page. Otherwise
   * it sits behind the title, including while that is still being found out.
   */
  contents: 'holds' | 'empty';
}

/**
 * An area's or a project's page, everything but what it holds: the scene, the title, the star and
 * the menu. One component, so the two pages cannot drift apart.
 *
 * What is done to the container sits in the top bar: the star, a project's bolt, and a menu with
 * About, Edit and Archive. What is made in it comes from the app's create button. Neither takes a row
 * above what it holds.
 *
 * While it is archived, Edit stays in place, unavailable, and Archive also sits under the title,
 * filled: the state is on the screen, and so is the way back.
 */
export function ContainerPage({
  target,
  entity,
  view,
  location,
  resources,
  control,
  contents,
  children,
  ...scroll
}: ContainerPageProps) {
  const favorite = useFavoriteToggle();
  const openParent = useOpenParent();
  const known = containerLookup(useHierarchy());
  const lifecycle = useLifecycleAction();
  const [menuOpen, setMenuOpen] = useState(false);

  const kind = target.type;
  const Scene = kind === 'area' ? Windmill : Campsite;
  const tones = kind === 'area' ? areaInk(target.id) : projectInk(target.id);
  // The hierarchy usually knows the name before the page's own Get answers.
  const title = entity?.title ?? known(target.id)?.title ?? 'Loading…';
  const archiveShown = view !== null && (view.standing !== 'active' || lifecycle.pending);
  const favoriteRead: FavoriteRead | null =
    entity === undefined ? null : { id: entity.id, isFavorite: entity.isFavorite };
  const body =
    entity?.body.format === 'markdown' && typeof entity.body.value === 'string'
      ? entity.body.value
      : '';

  return (
    <View className="flex-1">
      <ScenePage
        {...scroll}
        foot={contents === 'empty' ? <Scene tones={tones} /> : undefined}
        header={(scrolledTitle) =>
          resources.selection !== null ? (
            <SelectionBar {...resources.selection} />
          ) : (
            <LocationTopBar
              {...location}
              title={scrolledTitle}
              onBack={goBack}
              onOpenBrowse={() => {
                openBrowse(target);
              }}
              onOpenParent={openParent}
              onSearch={() => {
                openSearch(target);
              }}
              trailing={
                favoriteRead === null ? undefined : (
                  <>
                    {control}
                    <FavoriteButton
                      busy={favorite.isBusy(favoriteRead.id)}
                      favorited={favorite.isFavorite(favoriteRead)}
                      label={title}
                      onToggle={() => {
                        favorite.toggle(favoriteRead);
                      }}
                    />
                    <IconButton
                      accessibilityHint={`Read about, edit or archive this ${kind}`}
                      icon={Ellipsis}
                      label="More"
                      onPress={() => {
                        setMenuOpen(true);
                      }}
                      testID="container-menu"
                    />
                  </>
                )
              }
            />
          )
        }
        scene={
          contents === 'empty'
            ? undefined
            : { art: <Scene clear tones={tones} />, ground: tones.mid }
        }
        states={
          entity === undefined || !archiveShown ? undefined : (
            <ArchiveToggle
              action={lifecycle}
              revision={entity.revision}
              target={target}
              title={title}
              view={view}
            />
          )
        }
        title={title}
      >
        <RejectionNotice />
        {view === null ? null : <ArchiveLines action={lifecycle} view={view} />}
        {children}
      </ScenePage>

      <ContainerMenuSheet
        body={body}
        description={entity?.description ?? ''}
        editUnavailable={
          view === null || view.standing === 'active' ? undefined : UNAVAILABLE_WHILE_ARCHIVED_HINT
        }
        kind={kind}
        onArchive={
          view === null || lifecycle.pending || entity === undefined
            ? undefined
            : () => {
                void lifecycle.run({
                  id: target.id,
                  revision: entity.revision,
                  verb: view.canRestore ? 'restore' : 'archive',
                });
              }
        }
        archived={view?.canRestore === true}
        onClose={() => {
          setMenuOpen(false);
        }}
        onEdit={() => {
          openEditor(target.id);
        }}
        title={title}
        visible={menuOpen}
      />
      <Snackbar message={favorite.failureMessage} onHidden={favorite.dismiss} />
      <Snackbar {...resources.notice} />
    </View>
  );
}

const problemHeader = (
  <LocationTopBar
    onBack={goBack}
    onOpenBrowse={() => {
      openBrowse();
    }}
    onSearch={() => {
      openSearch(null);
    }}
    path={[]}
  />
);

/** The server looked and there is no such container, or the link names one of the other kind. */
export function ContainerMissing({
  kind,
  title,
  description,
}: {
  kind: ContainerType;
  title: string;
  description: string;
}) {
  return (
    <View className="flex-1">
      <ScenePage
        foot={kind === 'area' ? <Windmill tones={violet} /> : <Campsite tones={violet} />}
        header={() => problemHeader}
        title={title}
      >
        <View className="gap-6">
          <Text className="max-w-[340px] font-body text-[17px] leading-[25px] text-ink-soft">
            {description}
          </Text>
          <PrimaryButton label="Back to Home" onPress={openHome} />
        </View>
      </ScenePage>
    </View>
  );
}

/** The server could not be asked. Different from missing: this is a read to try again. */
export function ContainerFailed({
  title,
  onRetry,
  retrying,
}: {
  title: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <View className="flex-1">
      <Screen header={problemHeader}>
        <RejectionNotice className="mb-4" />
        <SectionError onRetry={onRetry} retrying={retrying} title={title} />
      </Screen>
    </View>
  );
}
