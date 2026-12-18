import { Check } from 'lucide-react';
import { FLOW_STEPS } from '../../lib/homeFlow.js';
import { cn } from '../../lib/cn.js';

/** Compact progress row for the Home workflow. `current` is a FLOW_STEPS id. */
export default function StepIndicator({ current }) {
  const at = FLOW_STEPS.findIndex((s) => s.id === current);
  return (
    <ol aria-label="Progress" className="flex items-center gap-1.5 overflow-x-auto text-xs sm:gap-2">
      {FLOW_STEPS.map((s, i) => {
        const done = i < at;
        const active = i === at;
        return (
          <li key={s.id} className="flex shrink-0 items-center gap-1.5 sm:gap-2" aria-current={active ? 'step' : undefined}>
            {i > 0 && <span aria-hidden="true" className={cn('h-px w-4 sm:w-8', done || active ? 'bg-indigo-300 dark:bg-indigo-500/50' : 'bg-zinc-200 dark:bg-zinc-800')} />}
            <span
              className={cn(
                'flex size-5 items-center justify-center rounded-full text-[11px] font-semibold',
                done && 'bg-indigo-600 text-white',
                active && 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-300 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/40',
                !done && !active && 'bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500'
              )}
            >
              {done ? <Check className="size-3" /> : i + 1}
            </span>
            <span className={cn('whitespace-nowrap', !active && 'max-sm:sr-only', active ? 'font-medium text-zinc-900 dark:text-white' : done ? 'text-zinc-600 dark:text-zinc-300' : 'text-zinc-400 dark:text-zinc-500')}>
              {s.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
