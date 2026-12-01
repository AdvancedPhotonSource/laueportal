import type { AxisChoice } from "@/api"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { surface } from "@/lib/styles"
import { cn } from "@/lib/utils"
import { NON_INDEXED_COLORS, type NonIndexedColor } from "@/viz"
import { unitLabel } from "./map-filter"
import { NumberField } from "./NumberField"
import type { IndexingView, ViewMode } from "./viewer-search"
import { isMarkerSize, MARKER_SIZE_RANGE } from "./viewer-slices"
import { useIndexingViewerStore } from "./viewer-store"

const NON_INDEXED_LABELS: Record<NonIndexedColor, string> = {
  gray: "Gray",
  red: "Red",
  blue: "Blue",
  green: "Green",
  transparent: "Transparent",
}

const XYZ = ["X", "Y", "Z"] as const

/** The pressed look of the strip's toggles (as the crystal card's). */
export const PRESSED =
  "aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary aria-pressed:hover:text-primary-foreground data-[pressed]:bg-primary data-[pressed]:text-primary-foreground"

/**
 * The Color Map's top strip: 2D or 3D (the URL's), the plotted axes (each mode keeps its own),
 * the marker size and the colour of non-indexed points. Choosing an axis already plotted swaps
 * the two.
 */
export function MapToolbar({
  view,
  onViewChange,
  axisChoices,
  axes,
}: {
  view: IndexingView
  onViewChange: (change: Partial<IndexingView>) => void
  axisChoices: readonly AxisChoice[]
  /** The axes plotted (resolved for the results). */
  axes: readonly string[] | null
}) {
  const map = useIndexingViewerStore((state) => state.map)
  const setMap = useIndexingViewerStore((state) => state.setMap)
  const labels = Object.fromEntries(
    axisChoices.map((axis) => [axis.value, unitLabel(axis.label)])
  )

  const setAxis = (index: number, value: string) => {
    if (!axes) return
    const next = [...axes]
    const other = next.indexOf(value)
    if (other >= 0) next[other] = next[index] as string
    next[index] = value
    if (view.mode === "3d") setMap({ axes3d: next as [string, string, string] })
    else setMap({ axes2d: next as [string, string] })
  }

  return (
    <div
      role="group"
      aria-label="Map view"
      className={cn(
        surface,
        "flex flex-wrap items-center gap-x-5 gap-y-2 px-3 py-2 text-sm"
      )}
    >
      <ToggleGroup
        aria-label="2D or 3D"
        variant="outline"
        size="sm"
        spacing={0}
        value={[view.mode]}
        onValueChange={(value) => {
          const mode = value[0] as ViewMode | undefined
          if (mode) onViewChange({ mode })
        }}
      >
        {(["2d", "3d"] as const).map((mode) => (
          <ToggleGroupItem
            key={mode}
            value={mode}
            className={cn("h-7 px-3", PRESSED)}
          >
            {mode.toUpperCase()}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {axes && (
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Axes</span>
          {axes.map((axis, index) => (
            <span
              key={`${view.mode}-${String(index)}`}
              className="flex items-center gap-1"
            >
              <span
                className="text-xs font-semibold"
                style={{ color: `var(--cell-${"abc"[index] ?? "a"})` }}
              >
                {XYZ[index]}
              </span>
              <InlineSelect
                label={`${XYZ[index] ?? ""} axis`}
                value={axis}
                options={axisChoices.map((choice) => ({
                  value: choice.value,
                  label: labels[choice.value] ?? choice.value,
                }))}
                onChange={(next) => {
                  setAxis(index, next)
                }}
                className="w-36"
              />
            </span>
          ))}
        </span>
      )}
      <label className="flex items-center gap-2">
        <span className="text-muted-foreground">Marker</span>
        <NumberField
          aria-label="Marker size"
          inputMode="numeric"
          value={map.markerSize}
          isValid={isMarkerSize}
          title={`${String(MARKER_SIZE_RANGE[0])} to ${String(MARKER_SIZE_RANGE[1])} px`}
          className="w-14"
          onCommit={(value) => {
            setMap({ markerSize: value })
          }}
        />
      </label>
      <span className="flex items-center gap-2">
        <span className="text-muted-foreground">Non-indexed</span>
        <InlineSelect
          label="Non-indexed"
          value={map.nonIndexed}
          options={NON_INDEXED_COLORS.map((value) => ({
            value,
            label: NON_INDEXED_LABELS[value],
          }))}
          onChange={(next) => {
            setMap({ nonIndexed: next })
          }}
          className="w-32"
        />
      </span>
    </div>
  )
}

/** A select without its own label row (the strip and the filter table name it beside or above). */
export function InlineSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  className?: string
}) {
  // A new list of options remounts the select: base-ui otherwise reports its own value change
  // (to one of the new options) as a choice, which would overwrite a stored setting.
  return (
    <Select
      key={options.map((o) => o.value).join("\u0000")}
      items={Object.fromEntries(options.map((o) => [o.value, o.label]))}
      value={value}
      onValueChange={(next) => {
        const option = options.find((o) => o.value === next)
        if (option) onChange(option.value)
      }}
    >
      <SelectTrigger size="sm" aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="w-auto">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
