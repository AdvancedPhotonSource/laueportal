import { PlusIcon, XIcon } from "lucide-react"
import { useMemo } from "react"

import type { MapFields } from "@/api"
import { ErrorState } from "@/components/ErrorState"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatCount, formatSignificant } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Control, Section } from "./controls"
import { useGoodnessLabel } from "./goodness-label"
import { shortLabel } from "./map-filter"
import { InlineSelect, PRESSED } from "./MapToolbar"
import { NumberField } from "./NumberField"
import {
  FRAME_LABELS,
  isStrainField,
  STRAIN_FIELD_NAMES,
  STRAIN_FIRST_FIELDS,
  STRAIN_UNIT,
  strainFieldGroup,
  strainFieldLabel,
  type StrainFieldGroup,
  type StrainFrame,
} from "./strain"
import {
  MAX_FILTER_STEPS,
  type ClipKind,
  type FilterOp,
  type FilterStep,
} from "./viewer-slices"
import { useIndexingViewerStore } from "./viewer-store"

const OP_LABELS: Record<FilterOp, string> = { ge: "≥", le: "≤", in: "in" }

/** The scalar fields named as the colour modes and the tables name them; the axes by their names. */
const FIELD_LABELS: Record<string, string> = {
  rms_error: "RMS Error",
  n_indexed: "N Indexed",
  n_patterns: "N Patterns",
  n_peaks: "N Peaks",
}

/** The map's own fields that are not axes: the Indexing group. */
const INDEXING_FIELDS = new Set([
  "goodness",
  "rms_error",
  "n_indexed",
  "n_patterns",
  "n_peaks",
])

type FieldGroup = "indexing" | "axes" | StrainFieldGroup

const GROUP_ORDER: readonly FieldGroup[] = [
  "indexing",
  "axes",
  "quality",
  "strain",
  "tensor",
]

function groupLabel(group: FieldGroup, frame: StrainFrame): string {
  switch (group) {
    case "indexing":
      return "Indexing"
    case "axes":
      return "Axes"
    case "quality":
      return "Strain quality"
    case "strain":
      return `Strain (${STRAIN_UNIT})`
    case "tensor":
      return `Strain tensor (${STRAIN_UNIT}, ${FRAME_LABELS[frame]})`
  }
}

function groupOf(field: string): FieldGroup {
  return (
    strainFieldGroup(field) ??
    (INDEXING_FIELDS.has(field) ? "indexing" : "axes")
  )
}

interface FieldOption {
  value: string
  label: string
  group: FieldGroup
}

const finite = (value: number) => Number.isFinite(value)

/** A fields read that failed (its busy retries spent): shown in the filter steps with Retry. */
export interface FieldsFailure {
  /** The map's own fields or the strain run's. */
  what: "map" | "strain"
  error: unknown
  /** Fields read before are still applied. */
  stale: boolean
  retry: () => void
  retrying: boolean
}

export interface ClipState {
  /** The normal in use and the choices for the plotted axes, with their labels. */
  normal: string
  normals: readonly { value: string; label: string }[]
  /** The records' range along the normal (µm); null without records. */
  range: [number, number] | null
  /** The plane's position (µm along the normal); null without records. */
  position: number | null
}

/**
 * The right panel's Clip & Filter tab: the clip (a slab or a half-space across the plotted axes)
 * and the filter steps, each row with the records kept after it and every row above. Changes apply
 * at once; the plot draws the records left out faint or not at all (the bar under it).
 */
export function ClipFilterPanel({
  indexingId,
  fields,
  clipState,
  stepCounts,
  clipCount,
  strainSource = null,
  strainMode = false,
  fieldsFailures = [],
}: {
  indexingId: number
  /**
   * The fields the steps read (null while they load or do not describe the shown map): the map's
   * own and, with a ready strain run, its fields (`strain:…`, strain in ×10⁻³).
   */
  fields: MapFields | null
  clipState: ClipState
  stepCounts: readonly (number | null)[]
  clipCount: number | null
  /** The strain run whose fields the steps read ("S1 · grain"); null without its fields. */
  strainSource?: string | null
  /** The colour is Strain: Add step offers a strain field first. */
  strainMode?: boolean
  /** The fields reads that failed; a step on their fields applies to nothing meanwhile. */
  fieldsFailures?: readonly FieldsFailure[]
}) {
  const clip = useIndexingViewerStore((state) => state.map.clip)
  const steps = useIndexingViewerStore((state) => state.map.filterSteps)
  const setMap = useIndexingViewerStore((state) => state.setMap)
  const goodness = useGoodnessLabel()
  const frame = useIndexingViewerStore((state) => state.strain.frame)
  const setClip = (change: Partial<typeof clip>) => {
    setMap({ clip: { ...clip, ...change } })
  }
  const setStep = (index: number, change: Partial<FilterStep>) => {
    setMap({
      filterSteps: steps.map((step, i) =>
        i === index ? { ...step, ...change } : step
      ),
    })
  }

  const fieldOptions = useMemo<FieldOption[]>(
    () =>
      (fields?.fields ?? []).map((field) => ({
        value: field.value,
        label:
          field.value === "goodness"
            ? goodness
            : (strainFieldLabel(field.value, frame) ??
              FIELD_LABELS[field.value] ??
              shortLabel(field.label)),
        group: groupOf(field.value),
      })),
    [fields, goodness, frame]
  )
  const hasStrainFields = fieldOptions.some((o) => isStrainField(o.value))
  // Each field's finite range, for the bounds' placeholders.
  const ranges = useMemo(() => {
    const out: Record<string, [number, number]> = {}
    for (const field of fields?.fields ?? []) {
      const values = fields?.values[field.value]
      if (!values) continue
      let lo = Infinity
      let hi = -Infinity
      for (const v of values)
        if (finite(v)) {
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
      if (lo <= hi) out[field.value] = [lo, hi]
    }
    return out
  }, [fields])

  const { range, position } = clipState
  const span = range ? range[1] - range[0] : 0
  const setPosition = (value: number) => {
    setClip({
      on: true,
      position: { indexingId, normal: clipState.normal, value },
    })
  }

  return (
    <div className="flex flex-col gap-4">
      <Section title="Clip">
        <Control label="On">
          <Checkbox
            aria-label="Clip on"
            checked={clip.on}
            onCheckedChange={(on) => {
              setClip({ on })
            }}
          />
        </Control>
        <Control label="Kind">
          <ToggleGroup
            aria-label="Clip kind"
            variant="outline"
            size="sm"
            spacing={0}
            value={[clip.kind]}
            onValueChange={(value) => {
              const kind = value[0] as ClipKind | undefined
              if (kind) setClip({ kind })
            }}
          >
            {(
              [
                ["slab", "Slab"],
                ["half", "Half-space"],
              ] as const
            ).map(([kind, label]) => (
              <ToggleGroupItem
                key={kind}
                value={kind}
                className={cn("h-7 px-2.5 text-xs", PRESSED)}
              >
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Control>
        <Control label="Normal">
          <InlineSelect
            label="Clip normal"
            value={clipState.normal}
            options={clipState.normals}
            onChange={(normal) => {
              // The select reports its value again when its options change (another mode's axes):
              // only a choice changes the stored normal.
              if (normal !== clipState.normal)
                setClip({ normal, position: null })
            }}
            className="w-full"
          />
        </Control>
        <Control label="Position">
          <input
            type="range"
            aria-label="Clip position"
            min={range?.[0] ?? 0}
            max={range?.[1] ?? 1}
            step={span > 0 ? span / 1000 : 1}
            value={position ?? 0}
            disabled={!range}
            className="h-4 min-w-0 accent-primary"
            onChange={(event) => {
              setPosition(Number(event.target.value))
            }}
          />
        </Control>
        <Control label="">
          <span className="flex items-center gap-1.5">
            <NumberField
              aria-label="Clip position (µm)"
              value={position === null ? null : Number(position.toPrecision(7))}
              isValid={finite}
              className="w-28"
              onCommit={setPosition}
            />
            <span className="text-xs text-muted-foreground">µm</span>
          </span>
        </Control>
        {clip.kind === "slab" && (
          <Control label="Thickness">
            <span className="flex items-center gap-1.5">
              <NumberField
                aria-label="Slab thickness (µm)"
                value={clip.thickness}
                isValid={(value) => value > 0}
                className="w-28"
                onCommit={(thickness) => {
                  setClip({ thickness })
                }}
              />
              <span className="text-xs text-muted-foreground">µm</span>
            </span>
          </Control>
        )}
        <Control label="Invert">
          <Checkbox
            aria-label="Invert the clip"
            checked={clip.invert}
            onCheckedChange={(invert) => {
              setClip({ invert })
            }}
          />
        </Control>
        {clipCount !== null && (
          <Control label="Kept">
            <span className="tabular-nums" role="status">
              {formatCount(clipCount)}
            </span>
          </Control>
        )}
      </Section>

      <Section title="Filter steps">
        {fieldsFailures.map((failure) => (
          <div
            key={failure.what}
            role="group"
            aria-label={
              failure.what === "strain"
                ? "Strain fields failed"
                : "Fields failed"
            }
          >
            <ErrorState
              error={failure.error}
              stale={failure.stale}
              onRetry={failure.retry}
              retrying={failure.retrying}
            />
          </div>
        ))}
        {strainSource !== null && hasStrainFields && (
          <p
            className="text-xs text-muted-foreground"
            aria-label="Strain fields"
          >
            Strain fields: {strainSource} ({STRAIN_UNIT})
          </p>
        )}
        {steps.length > 0 && (
          // Fixed columns: the field takes what the others leave, so a long field name truncates
          // (its full name is the trigger's tooltip) and a large count never pushes Remove off.
          <table
            aria-label="Filter steps"
            className="w-full table-fixed text-xs tabular-nums"
          >
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="w-5 font-normal">
                  <span className="sr-only">On</span>
                </th>
                <th className="font-normal">Field</th>
                <th className="w-13 font-normal">
                  <span className="sr-only">Comparison</span>
                </th>
                <th className="w-20 font-normal">Value</th>
                <th className="w-14 text-right font-normal">Kept</th>
                <th className="w-6 font-normal">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {steps.map((step, index) => {
                const known = fieldOptions.some((o) => o.value === step.field)
                const dataRange = ranges[step.field]
                const hint = (k: 0 | 1) =>
                  dataRange ? formatSignificant(dataRange[k]) : undefined
                const count = stepCounts[index] ?? null
                return (
                  <tr key={index} className="border-t align-top">
                    <td className="py-1">
                      <Checkbox
                        aria-label={`Step ${String(index + 1)} on`}
                        checked={step.on}
                        onCheckedChange={(on) => {
                          setStep(index, { on })
                        }}
                        className="mt-1.5"
                      />
                    </td>
                    <td className="min-w-0 py-1 pr-1">
                      <FieldSelect
                        label={`Step ${String(index + 1)} field`}
                        value={step.field}
                        options={
                          known
                            ? fieldOptions
                            : [
                                ...fieldOptions,
                                {
                                  value: step.field,
                                  label:
                                    strainFieldLabel(step.field, frame) ??
                                    step.field,
                                  group: groupOf(step.field),
                                },
                              ]
                        }
                        frame={frame}
                        onChange={(field) => {
                          setStep(index, { field, low: null, high: null })
                        }}
                      />
                    </td>
                    <td className="py-1 pr-1">
                      <InlineSelect
                        label={`Step ${String(index + 1)} comparison`}
                        value={step.op}
                        options={(["ge", "le", "in"] as const).map((op) => ({
                          value: op,
                          label: OP_LABELS[op],
                        }))}
                        onChange={(op) => {
                          setStep(index, { op })
                        }}
                        className="w-full px-1.5 text-xs"
                      />
                    </td>
                    <td className="py-1 pr-1">
                      <span className="flex flex-col gap-1">
                        {step.op !== "le" && (
                          <NumberField
                            aria-label={`Step ${String(index + 1)} ${step.op === "in" ? "low" : "value"}`}
                            value={step.low}
                            placeholder={hint(0)}
                            onCommit={(low) => {
                              setStep(index, { low })
                            }}
                            onClear={() => {
                              setStep(index, { low: null })
                            }}
                            title={
                              step.low === null ? undefined : String(step.low)
                            }
                            className="w-full px-1.5 text-xs md:text-xs"
                          />
                        )}
                        {step.op !== "ge" && (
                          <NumberField
                            aria-label={`Step ${String(index + 1)} ${step.op === "in" ? "high" : "value"}`}
                            value={step.high}
                            placeholder={hint(1)}
                            onCommit={(high) => {
                              setStep(index, { high })
                            }}
                            onClear={() => {
                              setStep(index, { high: null })
                            }}
                            title={
                              step.high === null ? undefined : String(step.high)
                            }
                            className="w-full px-1.5 text-xs md:text-xs"
                          />
                        )}
                      </span>
                    </td>
                    <td
                      className="truncate py-1 pt-2 pl-1 text-right"
                      aria-label={`Step ${String(index + 1)} kept`}
                      title={count === null ? undefined : formatCount(count)}
                    >
                      {count === null ? "—" : formatCount(count)}
                    </td>
                    <td className="py-1 text-right">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Remove step ${String(index + 1)}`}
                        title="Remove"
                        onClick={() => {
                          setMap({
                            filterSteps: steps.filter((_, i) => i !== index),
                          })
                        }}
                      >
                        <XIcon aria-hidden />
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        <div>
          <Button
            variant="outline"
            size="sm"
            disabled={
              fieldOptions.length === 0 || steps.length >= MAX_FILTER_STEPS
            }
            onClick={() => {
              const used = new Set(steps.map((step) => step.field))
              const offered = new Set(fieldOptions.map((o) => o.value))
              // In the Strain colour, the strain fields come first (the usual ones, then the rest).
              const order = strainMode
                ? [
                    ...STRAIN_FIRST_FIELDS,
                    ...STRAIN_FIELD_NAMES,
                    ...fieldOptions.map((o) => o.value),
                  ].filter((value) => offered.has(value))
                : fieldOptions.map((o) => o.value)
              const field =
                order.find((value) => !used.has(value)) ??
                fieldOptions[0]?.value ??
                "goodness"
              setMap({
                filterSteps: [
                  ...steps,
                  { on: true, field, op: "ge", low: null, high: null },
                ],
              })
            }}
          >
            <PlusIcon aria-hidden />
            Add step
          </Button>
        </div>
      </Section>
    </div>
  )
}

/**
 * The field of a step: the fields grouped (Indexing, Axes, Strain quality, Strain, Strain tensor
 * in the chosen frame), each named as the trigger shows it.
 */
function FieldSelect({
  label,
  value,
  options,
  frame,
  onChange,
}: {
  label: string
  value: string
  options: readonly FieldOption[]
  frame: StrainFrame
  onChange: (value: string) => void
}) {
  const shown = options.find((o) => o.value === value)?.label
  const groups = GROUP_ORDER.map((group) => ({
    group,
    options: options.filter((o) => o.group === group),
  })).filter((entry) => entry.options.length > 0)
  // A new list of options remounts the select: base-ui otherwise reports its own value change
  // (to one of the new options) as a choice, which would overwrite a stored step.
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
      <SelectTrigger
        size="sm"
        aria-label={label}
        title={shown}
        className="w-full max-w-40 min-w-0 text-xs"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="w-auto">
        {groups.map(({ group, options: grouped }) => (
          <SelectGroup key={group}>
            <SelectLabel>{groupLabel(group, frame)}</SelectLabel>
            {grouped.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The clip's normal choices with their labels: the plotted axes', then H and F. */
export function normalOptions(
  normals: readonly string[],
  labels: Readonly<Record<string, string>>
): { value: string; label: string }[] {
  return normals.map((value) => ({
    value,
    label: shortLabel(labels[value] ?? value),
  }))
}
