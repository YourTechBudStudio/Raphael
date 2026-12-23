/**
 * One ink family per drawing, from its paper down to its deepest line. The range stops well short of
 * the text ink, so a drawing always sits behind the words and controls on top of it.
 */
export interface Tones {
  readonly paper: string;
  readonly haze: string;
  readonly light: string;
  readonly mid: string;
  readonly deep: string;
  readonly shade: string;
  /** The warm or pale counterpoint that keeps a drawing from reading as one flat hue. */
  readonly glow: string;
}

export const violet: Tones = {
  paper: '#efe8fd',
  haze: '#dccffa',
  light: '#c3b0f2',
  mid: '#ae9aea',
  deep: '#8c75d6',
  shade: '#6650b4',
  glow: '#ffd9c4',
};

export const apricot: Tones = {
  paper: '#fff0e6',
  haze: '#ffdcc6',
  light: '#fdbf9c',
  mid: '#f4ac86',
  deep: '#dd8562',
  shade: '#a85a52',
  glow: '#fff1d6',
};

export const periwinkle: Tones = {
  paper: '#e8eefe',
  haze: '#cfdafc',
  light: '#a9bcf6',
  mid: '#91a7ee',
  deep: '#6c82d6',
  shade: '#4c60ad',
  glow: '#ffdcc8',
};

export const orchid: Tones = {
  paper: '#faeafb',
  haze: '#f0d1f1',
  light: '#e0aae3',
  mid: '#cf97d6',
  deep: '#ac6db8',
  shade: '#7f4a93',
  glow: '#ffdcc4',
};

export const rose: Tones = {
  paper: '#fdebef',
  haze: '#f9d3dc',
  light: '#f1abbd',
  mid: '#e595ac',
  deep: '#c56f8d',
  shade: '#8e4c70',
  glow: '#ffe8cb',
};
