// Which modules are on for the signed-in organisation (PRO-250). Billio can force one on or off
// per organisation on /admin; otherwise the build decides (src/lib/features.ts).

import { useMemo } from 'react';
import { useApp } from '@/context/AppContext';
import { ACCOUNTING_ENABLED, ASSISTANT_ENABLED } from '@/lib/features';
import { moduleOn } from '@/lib/admin';

export function useModules() {
  const { modules } = useApp();
  return useMemo(() => ({
    stock:      moduleOn(modules, 'stock', true),
    accounting: moduleOn(modules, 'accounting', ACCOUNTING_ENABLED),
    // The assistant's code is only built with VITE_ENABLE_ASSISTANT: Billio can switch it off for
    // an organisation, not on in a build that doesn't have it
    assistant:  ASSISTANT_ENABLED && modules.assistant !== false,
  }), [modules]);
}
