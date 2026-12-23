import { EmptyCanvas } from '../../../ui';

/** What a completely empty Home says, in place of both section headings. */
export function EmptyHome() {
  return (
    <EmptyCanvas
      body="Capture something new to get the wheels turning — decide where it belongs later."
      testID="home-empty"
      title="Your second brain is empty."
    />
  );
}
