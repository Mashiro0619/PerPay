"use client"

import * as React from "react"
import { cn } from "cn"
import {
  DayPicker,
  getDefaultClassNames,
  useDayPicker,
  type ClassNames,
  type CustomComponents,
  type DayButton,
  type Locale,
} from "react-day-picker"

import { Button, buttonVariants } from "@/components/ui/button"
import { ChevronLeftIcon, ChevronRightIcon, ChevronDownIcon } from "lucide-react"

const defaults = getDefaultClassNames()
const styles = {
  root: "w-fit",
  months: "relative flex flex-col gap-4 md:flex-row",
  month: "flex w-full flex-col gap-4",
  nav: "absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1",
  month_caption: "flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)",
  dropdowns: "flex h-(--cell-size) w-full items-center justify-center gap-1.5 text-sm font-medium",
  dropdown_root: "relative rounded-(--cell-radius)",
  dropdown: "absolute inset-0 bg-popover opacity-0",
  month_grid: "w-full border-collapse",
  weekdays: "flex",
  weekday: "flex-1 rounded-(--cell-radius) text-[0.8rem] font-normal text-muted-foreground select-none",
  week: "mt-2 flex w-full",
  week_number_header: "w-(--cell-size) select-none",
  week_number: "text-[0.8rem] text-muted-foreground select-none",
  range_start: "relative rounded-l-(--cell-radius) rounded-r-none bg-muted [&.rdp-range_end]:rounded-(--cell-radius) [&.rdp-range_end]:bg-transparent",
  range_middle: "rounded-none bg-muted",
  range_end: "relative rounded-r-(--cell-radius) rounded-l-none bg-muted [&.rdp-range_start]:rounded-(--cell-radius) [&.rdp-range_start]:bg-transparent [.rdp-range_start+&>button]:shadow-[inset_1px_0_0_color-mix(in_oklab,var(--background)_22%,transparent)]",
  today: "rounded-(--cell-radius) [&:not([data-selected=true])]:bg-muted [&:not([data-selected=true])]:font-medium [&:not([data-selected=true])]:text-foreground",
  outside: "text-muted-foreground aria-selected:text-muted-foreground",
  disabled: "text-muted-foreground opacity-50",
  hidden: "invisible",
} satisfies Partial<ClassNames>

const calendarClassNames = Object.fromEntries(
  (Object.keys(styles) as Array<keyof typeof styles>).map((slot) => [
    slot,
    cn(styles[slot], defaults[slot]),
  ])
)

// DayPicker uses these as component types. Keep their identity across range updates.
const calendarComponents = {
  Root({ rootRef, className, ...props }) {
    return <div data-slot="calendar" ref={rootRef} className={cn(className)} {...props} />
  },
  Chevron({ className, orientation, ...props }) {
    const Icon = orientation === "left" ? ChevronLeftIcon
      : orientation === "right" ? ChevronRightIcon
      : ChevronDownIcon
    return <Icon className={cn("size-4", className)} {...props} />
  },
  DayButton(props) {
    const { dayPickerProps } = useDayPicker()
    return <CalendarDayButton locale={dayPickerProps.locale} {...props} />
  },
  WeekNumber({ children, ...props }) {
    return (
      <td {...props}>
        <div className="flex size-(--cell-size) items-center justify-center text-center">
          {children}
        </div>
      </td>
    )
  },
} satisfies Partial<CustomComponents>

function Calendar({
  className,
  classNames,
  showOutsideDays,
  captionLayout = "label",
  buttonVariant = "ghost",
  locale,
  formatters,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  buttonVariant?: React.ComponentProps<typeof Button>["variant"]
}) {
  const navButton = cn(
    buttonVariants({ variant: buttonVariant }),
    "size-(--cell-size) p-0 select-none aria-disabled:opacity-50"
  )
  const resolvedShowOutsideDays = showOutsideDays ?? (props.numberOfMonths ?? 1) <= 1

  return (
    <DayPicker
      showOutsideDays={resolvedShowOutsideDays}
      className={cn(
        "group/calendar bg-background p-2 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(9)] md:[--cell-size:--spacing(8)] in-data-[slot=card-content]:bg-transparent in-data-[slot=popover-content]:bg-transparent",
        String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
        className
      )}
      captionLayout={captionLayout}
      locale={locale}
      formatters={{
        formatMonthDropdown: (date) =>
          date.toLocaleString(locale?.code, { month: "short" }),
        ...formatters,
      }}
      classNames={{
        ...calendarClassNames,
        button_previous: cn(navButton, defaults.button_previous),
        button_next: cn(navButton, defaults.button_next),
        caption_label: cn(
          "font-medium select-none",
          captionLayout === "label"
            ? "text-sm"
            : "flex items-center gap-1 rounded-(--cell-radius) text-sm [&>svg]:size-3.5 [&>svg]:text-muted-foreground",
          defaults.caption_label
        ),
        day: cn(
          "group/day relative aspect-square h-full w-full rounded-(--cell-radius) p-0 text-center select-none [&:last-child[data-selected=true]]:rounded-r-(--cell-radius) [&:last-child[data-selected=true]_button]:rounded-r-(--cell-radius)",
          props.showWeekNumber
            ? "[&:nth-child(2)[data-selected=true]]:rounded-l-(--cell-radius) [&:nth-child(2)[data-selected=true]_button]:rounded-l-(--cell-radius)"
            : "[&:first-child[data-selected=true]]:rounded-l-(--cell-radius) [&:first-child[data-selected=true]_button]:rounded-l-(--cell-radius)",
          defaults.day
        ),
        ...classNames,
      }}
      components={{ ...calendarComponents, ...components }}
      {...props}
    />
  )
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  locale,
  ...props
}: React.ComponentProps<typeof DayButton> & { locale?: Partial<Locale> }) {
  const ref = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (modifiers.focused && document.activeElement !== ref.current) {
      ref.current?.focus()
    }
  }, [modifiers.focused])

  const isRangeStart = Boolean(modifiers.range_start)
  const isRangeEnd = Boolean(modifiers.range_end)
  const isSelectedSingle =
    Boolean(modifiers.selected) &&
    ((isRangeStart && isRangeEnd) ||
      (!isRangeStart && !isRangeEnd && !modifiers.range_middle))

  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon"
      data-day={day.date.toLocaleDateString(locale?.code)}
      data-selected-single={isSelectedSingle}
      data-range-start={isRangeStart && !isRangeEnd}
      data-range-end={isRangeEnd && !isRangeStart}
      data-range-middle={modifiers.range_middle}
      className={cn(
        "relative flex aspect-square size-auto w-full min-w-(--cell-size) flex-col gap-1 rounded-(--cell-radius) border-0 leading-none font-normal focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-1 focus-visible:ring-offset-background data-[range-end=true]:rounded-l-none data-[range-end=true]:rounded-r-(--cell-radius) data-[range-end=true]:bg-primary data-[range-end=true]:font-medium data-[range-end=true]:text-primary-foreground data-[range-end=true]:hover:bg-primary/90 data-[range-end=true]:hover:text-primary-foreground dark:data-[range-end=true]:hover:bg-primary/90 dark:data-[range-end=true]:hover:text-primary-foreground data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-muted data-[range-middle=true]:text-foreground data-[range-middle=true]:hover:bg-accent data-[range-middle=true]:hover:text-accent-foreground dark:data-[range-middle=true]:hover:bg-accent dark:data-[range-middle=true]:hover:text-accent-foreground data-[range-start=true]:rounded-l-(--cell-radius) data-[range-start=true]:rounded-r-none data-[range-start=true]:bg-primary data-[range-start=true]:font-medium data-[range-start=true]:text-primary-foreground data-[range-start=true]:hover:bg-primary/90 data-[range-start=true]:hover:text-primary-foreground dark:data-[range-start=true]:hover:bg-primary/90 dark:data-[range-start=true]:hover:text-primary-foreground data-[selected-single=true]:rounded-(--cell-radius) data-[selected-single=true]:bg-primary data-[selected-single=true]:font-medium data-[selected-single=true]:text-primary-foreground data-[selected-single=true]:hover:bg-primary/90 data-[selected-single=true]:hover:text-primary-foreground dark:data-[selected-single=true]:hover:bg-primary/90 dark:data-[selected-single=true]:hover:text-primary-foreground [&>span]:text-xs [&>span]:opacity-70",
        defaults.day,
        className
      )}
      {...props}
    />
  )
}

export { Calendar, CalendarDayButton }
