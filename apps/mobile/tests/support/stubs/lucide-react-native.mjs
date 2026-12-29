/**
 * The Lucide icons this app names, as inert markers carrying their own names.
 *
 * Enumerated rather than proxied, because ES named exports have to exist statically. The list is
 * every icon `src` imports; an icon added there and missed here fails as a missing export, which is
 * the right way round - a silently undefined component would surface as an unrelated render error.
 */

import { createElement } from 'react';

const icon = (name) => {
  const Icon = () => createElement('i', { 'data-icon': name });
  Icon.displayName = name;

  return Icon;
};

export const AlignLeft = icon('AlignLeft');
export const Archive = icon('Archive');
export const Bold = icon('Bold');
export const Check = icon('Check');
export const ChevronDown = icon('ChevronDown');
export const ChevronLeft = icon('ChevronLeft');
export const ChevronRight = icon('ChevronRight');
export const CloudOff = icon('CloudOff');
export const Code = icon('Code');
export const Ellipsis = icon('Ellipsis');
export const Eye = icon('Eye');
export const EyeOff = icon('EyeOff');
export const FileText = icon('FileText');
export const Heading1 = icon('Heading1');
export const Heading2 = icon('Heading2');
export const Heading3 = icon('Heading3');
export const Image = icon('Image');
export const Italic = icon('Italic');
export const Layers = icon('Layers');
export const List = icon('List');
export const ListIndentDecrease = icon('ListIndentDecrease');
export const ListIndentIncrease = icon('ListIndentIncrease');
export const ListOrdered = icon('ListOrdered');
export const Mic = icon('Mic');
export const Minus = icon('Minus');
export const Pause = icon('Pause');
export const Pencil = icon('Pencil');
export const Pilcrow = icon('Pilcrow');
export const Play = icon('Play');
export const Plus = icon('Plus');
export const Quote = icon('Quote');
export const Redo2 = icon('Redo2');
export const Search = icon('Search');
export const Settings = icon('Settings');
export const SlidersHorizontal = icon('SlidersHorizontal');
export const Square = icon('Square');
export const SquareCode = icon('SquareCode');
export const Star = icon('Star');
export const Strikethrough = icon('Strikethrough');
export const Tag = icon('Tag');
export const Undo2 = icon('Undo2');
export const X = icon('X');
export const Server = icon('Server');
export const Smartphone = icon('Smartphone');
export const GitCompareArrows = icon('GitCompareArrows');
export const MapPin = icon('MapPin');
export const Trash2 = icon('Trash2');
export const ArrowLeftRight = icon('ArrowLeftRight');
export const Hourglass = icon('Hourglass');
export const Lock = icon('Lock');
export const RotateCcw = icon('RotateCcw');
export const TriangleAlert = icon('TriangleAlert');
export const Unplug = icon('Unplug');
export const Folder = icon('Folder');
export const ListTree = icon('ListTree');
export const ServerOff = icon('ServerOff');
export const Shapes = icon('Shapes');
export const SquarePen = icon('SquarePen');
export const Target = icon('Target');
export const ArchiveRestore = icon('ArchiveRestore');
// Temporary: files mock for story #24.
export const Camera = icon('Camera');
export const File = icon('File');
export const Images = icon('Images');
export const Paperclip = icon('Paperclip');
export const Presentation = icon('Presentation');
export const FolderInput = icon('FolderInput');
