import { useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useConnectionSession } from '../../connection';
import { knownTags } from './cache.ts';

/** `knownTags`, read afresh each time `open` turns true. */
export const useKnownTags = (open: boolean): readonly string[] => {
  const client = useQueryClient();
  const activation = useConnectionSession()?.activation ?? -1;

  return useMemo(() => (open ? knownTags(client, activation) : []), [client, activation, open]);
};
