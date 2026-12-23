import { LinearGradient, Stop } from 'react-native-svg';

/** A top-to-bottom gradient. Every sky, sea and mist here is one of these. */
export function Wash({
  id,
  stops,
}: {
  id: string;
  stops: readonly (readonly [offset: number, color: string, opacity?: number])[];
}) {
  return (
    <LinearGradient id={id} x1={0} x2={0} y1={0} y2={1}>
      {stops.map(([offset, color, opacity = 1]) => (
        <Stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />
      ))}
    </LinearGradient>
  );
}
