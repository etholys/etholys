'use client';

import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import ChorusContactsManager from '@/components/meet/ChorusContactsManager';

export default function ChorusContactsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center bg-[color:var(--sys-canvas-bg,#07111A)]">
          <Loader2 className="h-8 w-8 animate-spin text-teal-300" />
        </div>
      }
    >
      <ChorusContactsManager />
    </Suspense>
  );
}
