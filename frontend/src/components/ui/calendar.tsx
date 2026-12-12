import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DayPicker, type ChevronProps } from 'react-day-picker';

import { cn } from '../../lib/utils';
import { buttonVariants } from './button-variants';

export type CalendarProps = React.ComponentProps<typeof DayPicker>;

// Renders the shared date picker calendar.
function Calendar({ className, classNames, showOutsideDays = true, ...props }: CalendarProps) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn('p-3', className)}
      classNames={{
        months: 'relative flex flex-col space-y-4 sm:flex-row sm:space-x-4 sm:space-y-0',
        month: 'space-y-4',
        month_caption: 'flex h-7 items-center justify-center pt-1',
        caption_label: 'text-sm font-medium',
        nav: 'absolute inset-x-0 top-0 z-10 flex items-center justify-between',
        button_previous: cn(
          buttonVariants({ variant: 'outline', size: 'icon' }),
          'h-7 w-7 bg-transparent p-0 opacity-70 hover:opacity-100'
        ),
        button_next: cn(
          buttonVariants({ variant: 'outline', size: 'icon' }),
          'h-7 w-7 bg-transparent p-0 opacity-70 hover:opacity-100'
        ),
        month_grid: 'w-full border-collapse space-y-1',
        weekdays: 'flex',
        weekday: 'w-9 rounded-md text-[0.8rem] font-normal text-slate-500',
        week: 'mt-2 flex w-full',
        day: 'relative h-9 w-9 p-0 text-center text-sm focus-within:relative focus-within:z-20',
        day_button: cn(buttonVariants({ variant: 'ghost' }), 'h-9 w-9 p-0 font-normal'),
        selected:
          '[&>button]:bg-slate-900 [&>button]:text-white [&>button]:hover:bg-slate-900 [&>button]:hover:text-white [&>button]:focus:bg-slate-900 [&>button]:focus:text-white',
        range_start: 'rounded-l-md bg-slate-100',
        range_end: 'rounded-r-md bg-slate-100',
        range_middle:
          'bg-slate-100 [&>button]:bg-transparent! [&>button]:text-slate-900! [&>button]:hover:bg-slate-200!',
        today:
          '[&:not([aria-selected])>button]:bg-slate-100 [&:not([aria-selected])>button]:text-slate-900',
        outside: 'text-slate-400 opacity-60 aria-selected:bg-slate-100/60',
        disabled: 'text-slate-400 opacity-50',
        hidden: 'invisible',
        ...classNames,
      }}
      components={{
        Chevron: ({ className: iconClassName, orientation }: ChevronProps) =>
          orientation === 'left' ? (
            <ChevronLeft className={cn('h-4 w-4', iconClassName)} />
          ) : (
            <ChevronRight className={cn('h-4 w-4', iconClassName)} />
          ),
      }}
      {...props}
    />
  );
}

Calendar.displayName = 'Calendar';

export { Calendar };
