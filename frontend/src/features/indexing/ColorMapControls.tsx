import { Link } from "@tanstack/react-router"
import { useEffect, type ReactNode } from "react"

import {
  MapColor,
  OrientationSymmetry,
  type ColorModeChoice,
  type StrainRunItem,
} from "@/api"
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
import { runStatusText } from "@/lib/run-status"
import { cn } from "@/lib/utils"
import { COLORMAP_LABELS, MAP_PALETTES } from "@/viz"
import { PRESSED } from "./MapToolbar"
import { MatrixField, NumberField } from "./NumberField"
import { Choice, Control, Section, type Option } from "./controls"
import { centerText, patternText } from "./pole-figure"
import { poleReferenceOf, rodriguesStepOf } from "./color-map"
import {
  isActiveRun,
  isReadyRun,
  QUANTITY_GROUPS,
  QUANTITY_LABELS,
  quantityInfo,
  runText,
} from "./strain"
import { formatHkl, STRAIN_COLOR, type IndexingView } from "./viewer-search"
import {
  FRAME_LABELS,
  isScalarMode,
  isStep,
  STRAIN_FRAMES,
  SURFACE_LABELS,
  SURFACES,
  type RodriguesReference,
  type StrainFrame,
  type SurfaceChoice,
} from "./viewer-slices"
import { useGoodnessLabel } from "./goodness-label"
import { useIndexingViewerStore } from "./viewer-store"

/** The colour modes' labels, until the summary names them. */
const COLOR_LABELS: Record<MapColor, string> = {
  cubic_ipf: "Cubic IPF",
  rodrigues: "Rodrigues RGB",
  misorientation: "Misorientation",
  pole_hsv: "Pole Figure HSV",
  n_indexed: "N Indexed",
  goodness: "Goodness",
  rms_error: "RMS Error",
  n_patterns: "N Patterns",
}

const SYMMETRY_LABELS: Record<OrientationSymmetry, string> = {
  auto: "Auto (crystal)",
  cubic: "Cubic",
  hexagonal: "Hexagonal",
  none: "None",
}

const REFERENCE_LABELS: Record<RodriguesReference, string> = {
  lab: "Lab system",
  step: "Step #",
  custom: "Custom G_ref",
}

const XYZ = ["x", "y", "z"] as const

const LINK_CLASS = "text-link underline-offset-4 hover:underline"

/** The indexing run's strain runs, as the Color Map reads them. */
export interface StrainRuns {
  /** Newest first; undefined while they load (or cannot be read). */
  runs: readonly StrainRunItem[] | undefined
  /** The run shown (`activeStrainRun`). */
  active: StrainRunItem | null
}

type ColorSource = "indexing" | "strain"

/**
 * The Color Map tab's colour controls (its left column): the colour source (Indexing or Strain);
 * for Indexing the colour mode and its settings, the legend slot (`legend`) and the IPF surface;
 * for Strain the run, the quantity and a tensor component's frame. The colour is the URL's
 * (`view`, `onViewChange`); the rest is the store's. Numbers apply on Enter or on leaving the
 * field. 2D/3D, the axes, the marker and the non-indexed colour are the top strip's (MapToolbar).
 */
export function ColorMapControls({
  indexingId,
  view,
  onViewChange,
  colorModes,
  legend,
  strain,
}: {
  indexingId: number
  view: IndexingView
  onViewChange: (change: Partial<IndexingView>) => void
  /** The summary's colour modes (each with whether it is available and why not). */
  colorModes: readonly ColorModeChoice[] | undefined
  /** The legend of the plot shown (key image, or palette and reverse for a scalar mode). */
  legend: ReactNode
  strain: StrainRuns
}) {
  const map = useIndexingViewerStore((state) => state.map)
  const setMap = useIndexingViewerStore((state) => state.setMap)
  const color = view.color
  // The Indexing mode that Strain → Indexing returns to, kept in the store across tab visits.
  const lastIndexing = useIndexingViewerStore(
    (state) => state.lastIndexingColor
  )
  const setLastIndexing = useIndexingViewerStore(
    (state) => state.setLastIndexingColor
  )
  useEffect(() => {
    if (color !== STRAIN_COLOR) setLastIndexing(color)
  }, [color, setLastIndexing])

  const runs = strain.runs ?? []
  const anyReady = runs.some(isReadyRun)
  // The run Strain shows: the one already shown when ready, else the newest ready one.
  const target =
    strain.active && isReadyRun(strain.active)
      ? strain.active
      : runs.find(isReadyRun)
  const running = runs.some(isActiveRun)
  const toStrainTab = () => {
    onViewChange({ tab: "strain" })
  }
  const source: ColorSource = color === STRAIN_COLOR ? "strain" : "indexing"
  return (
    <div className="flex flex-col gap-4">
      <Section title="Color">
        <Control label="Source">
          <ToggleGroup
            aria-label="Color source"
            variant="outline"
            size="sm"
            spacing={0}
            className="w-full"
            value={[source]}
            onValueChange={(value) => {
              const next = value[0] as ColorSource | undefined
              if (next === "strain" && source !== "strain") {
                // The URL names the run shown (a copied link opens the same one).
                onViewChange({
                  color: STRAIN_COLOR,
                  ...(target && { strain: target.strain_id }),
                })
                if (!map.cellCollapsed) setMap({ panel: "strain" })
              } else if (next === "indexing" && source !== "indexing") {
                onViewChange({ color: lastIndexing })
              }
            }}
          >
            <ToggleGroupItem
              value="indexing"
              className={cn("h-7 flex-1 px-2", PRESSED)}
            >
              Indexing
            </ToggleGroupItem>
            <ToggleGroupItem
              value="strain"
              disabled={!anyReady && source !== "strain"}
              title={
                anyReady
                  ? undefined
                  : running
                    ? "No finished strain run yet"
                    : "No strain run yet"
              }
              className={cn(
                "h-7 flex-1 px-2 disabled:pointer-events-auto",
                PRESSED
              )}
            >
              Strain
            </ToggleGroupItem>
          </ToggleGroup>
        </Control>
        {!anyReady && strain.runs !== undefined && (
          <Control label="">
            <Button
              variant="link"
              size="sm"
              className="h-auto justify-start p-0 text-link"
              onClick={toStrainTab}
            >
              {running ? "Strain running…" : "Run strain…"}
            </Button>
          </Control>
        )}
        {color === STRAIN_COLOR ? (
          <StrainColorControls
            strain={strain}
            onViewChange={onViewChange}
            onManage={toStrainTab}
          />
        ) : (
          <IndexingColorControls
            indexingId={indexingId}
            view={view}
            color={color}
            colorModes={colorModes}
            onViewChange={onViewChange}
          />
        )}
        {legend}
      </Section>

      {color === MapColor.cubic_ipf && (
        <Section title="Projection">
          <Choice<SurfaceChoice>
            label="Surface"
            value={map.surface}
            options={SURFACES.map((value) => ({
              value,
              label: SURFACE_LABELS[value],
            }))}
            onChange={(next) => {
              setMap({ surface: next })
            }}
          />
          {map.surface === "custom" && (
            <MatrixField
              label="Custom frame"
              rows={["tilt", "roll", "normal"]}
              columns={XYZ}
              values={map.surfaceMatrix}
              onChange={(values) => {
                if (values.every((v) => v !== null)) {
                  setMap({ surfaceMatrix: values })
                }
              }}
            />
          )}
        </Section>
      )}
    </div>
  )
}

/** The Indexing source's colour mode and its settings. */
function IndexingColorControls({
  indexingId,
  view,
  color,
  colorModes,
  onViewChange,
}: {
  indexingId: number
  view: IndexingView
  color: MapColor
  colorModes: readonly ColorModeChoice[] | undefined
  onViewChange: (change: Partial<IndexingView>) => void
}) {
  const map = useIndexingViewerStore((state) => state.map)
  const poleSurface = useIndexingViewerStore((state) => state.pole.surface)
  const poleRadius = useIndexingViewerStore((state) => state.pole.radius)
  const reference = useIndexingViewerStore((state) =>
    poleReferenceOf(state.pole, indexingId)
  )
  const setMap = useIndexingViewerStore((state) => state.setMap)
  const goodnessLabel = useGoodnessLabel()

  const modeOptions: Option<MapColor>[] = Object.values(MapColor).map(
    (value) => {
      const choice = colorModes?.find((mode) => mode.value === value)
      return {
        value,
        label:
          value === MapColor.goodness
            ? goodnessLabel
            : (choice?.label ?? COLOR_LABELS[value]),
        reason:
          choice && !choice.available ? (choice.reason ?? "unavailable") : null,
      }
    }
  )
  return (
    <>
      <Choice
        label="Color by"
        value={color}
        options={modeOptions}
        onChange={(next) => {
          onViewChange({ color: next })
        }}
      />
      {(color === MapColor.rodrigues || color === MapColor.misorientation) && (
        <Choice
          label="Symmetry"
          value={map.rodriguesSymmetry}
          options={Object.values(OrientationSymmetry).map((value) => ({
            value,
            label: SYMMETRY_LABELS[value],
          }))}
          onChange={(next) => {
            setMap({ rodriguesSymmetry: next })
          }}
        />
      )}
      {color === MapColor.rodrigues && (
        <>
          <Choice
            label="Reference"
            value={map.rodriguesReference}
            options={(["lab", "step", "custom"] as const).map((value) => ({
              value,
              label: REFERENCE_LABELS[value],
            }))}
            onChange={(next) => {
              setMap({ rodriguesReference: next })
            }}
          />
          {map.rodriguesReference === "step" && (
            <Control label="Ref step">
              <NumberField
                aria-label="Reference step"
                title="Its pattern 0 is the reference orientation"
                inputMode="numeric"
                value={rodriguesStepOf(map, indexingId)}
                isValid={isStep}
                onCommit={(value) => {
                  setMap({ rodriguesStep: { indexingId, step: value } })
                }}
              />
            </Control>
          )}
          {map.rodriguesReference === "custom" && (
            <MatrixField
              label="G_ref"
              title="Rows a*, b*, c*, in 1/nm including 2π"
              rows={["a*", "b*", "c*"]}
              columns={XYZ}
              values={map.rodriguesMatrix}
              onChange={(values) => {
                setMap({ rodriguesMatrix: values })
              }}
            />
          )}
        </>
      )}
      {color === MapColor.misorientation && (
        <Control label="Reference">
          <PoleSetting>{patternText(reference?.pattern ?? null)}</PoleSetting>
        </Control>
      )}
      {color === MapColor.pole_hsv && (
        <>
          <Control label="HKL">
            <PoleSetting>{formatHkl(view.hkl)}</PoleSetting>
          </Control>
          <Control label="Surface">
            <PoleSetting>{SURFACE_LABELS[poleSurface]}</PoleSetting>
          </Control>
          <Control label="HSV radius">
            <PoleSetting>{poleRadius}°</PoleSetting>
          </Control>
          <Control label="Center">
            <PoleSetting>{centerText(reference?.center ?? null)}</PoleSetting>
          </Control>
        </>
      )}
    </>
  )
}

/**
 * The Strain source's controls: the run (`S4 · name`; a run that is not ready shows its status and
 * cannot be chosen), its job and Manage… (the Strain tab), the quantity and, for a tensor
 * component, its frame.
 */
function StrainColorControls({
  strain,
  onViewChange,
  onManage,
}: {
  strain: StrainRuns
  onViewChange: (change: Partial<IndexingView>) => void
  onManage: () => void
}) {
  const settings = useIndexingViewerStore((state) => state.strain)
  const setStrain = useIndexingViewerStore((state) => state.setStrain)
  const runs = strain.runs ?? []
  const active = strain.active
  const { tensor } = quantityInfo(settings.quantity)
  const items = Object.fromEntries(
    runs.map((run) => [String(run.strain_id), runText(run)])
  )
  return (
    <>
      {runs.length > 0 && (
        <StackedControl label="Run">
          <Select
            items={items}
            value={active ? String(active.strain_id) : null}
            onValueChange={(next) => {
              if (next) onViewChange({ strain: Number(next) })
            }}
          >
            <SelectTrigger size="sm" aria-label="Strain run" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="w-auto">
              {runs.map((run) => {
                const ready = isReadyRun(run)
                return (
                  <SelectItem
                    key={run.strain_id}
                    value={String(run.strain_id)}
                    disabled={!ready}
                  >
                    {runText(run)}
                    {!ready && (
                      <span className="text-muted-foreground">
                        {" "}
                        ({runStatusText(run.job.status)})
                      </span>
                    )}
                  </SelectItem>
                )
              })}
            </SelectContent>
          </Select>
        </StackedControl>
      )}
      {active && (
        <span className="flex items-center gap-3 text-sm">
          <Link
            to="/jobs/$jobId"
            params={{ jobId: String(active.job.job_id) }}
            className={LINK_CLASS}
          >
            Job {active.job.job_id}
          </Link>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-link"
            onClick={onManage}
          >
            Manage…
          </Button>
        </span>
      )}
      <StackedControl label="Quantity">
        <Select
          items={QUANTITY_LABELS}
          value={settings.quantity}
          onValueChange={(next) => {
            if (next) setStrain({ quantity: next })
          }}
        >
          <SelectTrigger size="sm" aria-label="Quantity" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="w-auto">
            {QUANTITY_GROUPS.map((group) => (
              <SelectGroup key={group.label}>
                <SelectLabel>{group.label}</SelectLabel>
                {group.quantities.map((quantity) => (
                  <SelectItem key={quantity} value={quantity}>
                    {QUANTITY_LABELS[quantity]}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </StackedControl>
      {tensor && (
        <StackedControl label="Frame">
          <ToggleGroup
            aria-label="Frame"
            variant="outline"
            size="sm"
            spacing={0}
            className="w-full"
            value={[settings.frame]}
            onValueChange={(value) => {
              const frame = value[0] as StrainFrame | undefined
              if (frame) setStrain({ frame })
            }}
          >
            {STRAIN_FRAMES.map((frame) => (
              <ToggleGroupItem
                key={frame}
                value={frame}
                className={cn("h-7 flex-1 px-2 text-xs", PRESSED)}
              >
                {FRAME_LABELS[frame]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </StackedControl>
      )}
    </>
  )
}

/**
 * A control under its label, as wide as the column: a run's or quantity's long name, or the frame's
 * three choices.
 */
function StackedControl({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

/** A scalar mode's palette and reverse (the range is the colorbar's, under the plot). */
export function ScalarPaletteControls({ color }: { color: MapColor }) {
  const settings = useIndexingViewerStore((state) =>
    isScalarMode(color) ? state.map.scalar[color] : null
  )
  const setScalar = useIndexingViewerStore((state) => state.setScalar)
  if (!settings || !isScalarMode(color)) return null
  return (
    <>
      <Choice
        label="Palette"
        value={settings.palette}
        options={MAP_PALETTES.map((value) => ({
          value,
          label: COLORMAP_LABELS[value],
        }))}
        onChange={(palette) => {
          setScalar(color, { palette })
        }}
      />
      <Control label="">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={settings.reverse}
            onCheckedChange={(reverse) => {
              setScalar(color, { reverse })
            }}
          />
          Reverse
        </label>
      </Control>
    </>
  )
}

/** A setting of the pole figure the map reads, shown read-only (it is set on the Pole Figure tab). */
function PoleSetting({ children }: { children: ReactNode }) {
  return (
    <span className="truncate tabular-nums" title="Set on the Pole Figure tab">
      {children}
    </span>
  )
}
