import { File, FileText, Folder, Target, type LucideIcon } from 'lucide-react-native';

/**
 * What each kind of thing is, as a plain icon: a folder for an area, a target for a project, a page
 * for a note, a sheet for a file.
 *
 * For controls and choices, where nothing exists yet to have a picture. Something that does exist
 * draws its own `NodeMark` instead.
 */
export const KIND_ICONS: Record<'area' | 'project' | 'note' | 'file', LucideIcon> = {
  area: Folder,
  project: Target,
  note: FileText,
  file: File,
};
